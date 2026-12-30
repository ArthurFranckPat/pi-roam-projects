// The threads list: which group a thread is in, the line it shows, search.
import assert from "node:assert/strict";
import { it } from "node:test";
import { checkValue, type EpochMs } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import type { SubagentRow } from "@earendil-works/pi-roam/v1/sessions";
import { type Place, ThreadPools } from "../contract.ts";
import { chooseModelText, fromPool, poolFromStored, poolWords, withModel, withoutModel } from "../src/agents/models.ts";
import { followsMain, machineNamed, notHere, notOwn, placeLine, threadNow } from "../src/agents/places.ts";
import { projectPrompt, waitsForThread } from "../src/agents/prompt.ts";
import { pullNow } from "../src/pull-requests/pulls.ts";
import { pullsIn } from "../src/pull-requests/pulls-in.ts";
import { firstProject } from "../src/shared/one-project.ts";
import { pullGroups, threadGroups } from "../src/shared/threads.ts";

const row = (key: string, name: string, run: SubagentRow["run"], at: number): SubagentRow => ({
	conversation: key as ConversationKey,
	name,
	run,
	lastActivityAt: at as EpochMs,
	model: null,
	location: null,
	forked: false,
});

const source = {
	open: [
		row("2", "Render threads", { kind: "busy" }, 10),
		row("3", "Export comments", { kind: "idle" }, 20),
		row("4", "Test terminals", { kind: "idle" }, 30),
		row("5", "Write docs", { kind: "failed", reason: "model" }, 40),
		row("6", "Just started", { kind: "idle" }, 0),
	],
	archived: [row("7", "Data model", { kind: "idle" }, 5)],
	notes: { 3: { line: "Export works", at: 1 as EpochMs }, 4: { line: "Four layouts pass", at: 1 as EpochMs } },
	outputs: {},
	pulls: {},
	questions: new Map([
		["3", "Send resolved comments too?"],
		["7", "An old question"],
	]),
};
const tools = {
	spawn: "spawn",
	send: "send",
	stop: "stop",
	ask: "ask",
	note: "note",
	addFiles: "add",
	showArtifact: "show",
	remember: "remember",
	editMemory: "edit",
	makeWorktree: "make",
	removeWorktree: "remove",
};

const names = (group: "needs" | "failed" | "working" | "idle" | "resolved", query?: string) =>
	threadGroups(source, query)
		.get(group)!
		.map(({ name }) => name);

it("groups threads by what they need", () => {
	assert.deepEqual(names("needs"), ["Export comments"]);
	assert.deepEqual(names("failed"), ["Write docs"]);
	assert.deepEqual(names("working"), ["Render threads", "Just started"]);
	assert.deepEqual(names("idle"), ["Test terminals"]);
	assert.deepEqual(names("resolved"), ["Data model"]);
});

it("shows the question over the note, and searches both names and lines", () => {
	assert.equal(threadGroups(source).get("needs")![0]!.line, "Send resolved comments too?");
	assert.deepEqual(names("idle", "layouts"), ["Test terminals"]);
	assert.deepEqual(names("working", "layouts"), []);
});

it("tells the two roles apart, and adds what a person gave the project only when there is some", () => {
	const nothing = { instructions: " ", memory: "", places: [], own: undefined, vm: false, pins: [], files: [] };
	assert.match(projectPrompt("orchestrator", nothing, tools), /you are its orchestrator/);
	assert.doesNotMatch(projectPrompt("orchestrator", nothing, tools), /as a person wrote them|Pinned in|Also added/);
	const context = {
		instructions: "Ship it",
		memory: "- Use bun",
		places: ["workshop"],
		own: undefined,
		vm: false,
		pins: ["/w/brief.md"],
		files: ["/w/a.png"],
	};
	assert.match(
		projectPrompt("thread", context, tools),
		/You are a thread[\s\S]*Ship it[\s\S]*- Use bun[\s\S]*Pinned[\s\S]*- \/w\/brief\.md[\s\S]*- \/w\/a\.png$/,
	);
});

it("tells the orchestrator the models the person chose for threads, and tells no thread", () => {
	const context = {
		instructions: "",
		memory: "",
		places: [],
		own: undefined,
		vm: false,
		threadModels: [
			{ provider: "anthropic" as ProviderId, model: "claude-sonnet-4-5" as ModelId },
			{ provider: "openai" as ProviderId, model: "gpt-5-mini" as ModelId },
		],
		pins: [],
		files: [],
	};
	const prompt = projectPrompt("orchestrator", context, tools);
	assert.match(
		prompt,
		/The person chose the models threads may run on: anthropic\/claude-sonnet-4-5, openai\/gpt-5-mini\./,
	);
	assert.match(
		prompt,
		/choose both the model and the thinking level \(the effort: off, minimal, low, medium, high, xhigh, max\)/,
	);
	assert.doesNotMatch(projectPrompt("thread", context, tools), /claude-sonnet-4-5/);
	assert.doesNotMatch(
		projectPrompt("orchestrator", { ...context, threadModels: [] }, tools),
		/The person chose the models threads may run on/,
	);
});

it("gives each thread the model it runs on", () => {
	const model = {
		provider: "anthropic" as ProviderId,
		model: "claude-sonnet-4-5" as ModelId,
		thinking: "high" as const,
	};
	const withModel = { ...source, open: source.open.map((row, at) => (at === 0 ? { ...row, model } : row)) };
	const thread = threadGroups(withModel)
		.get("working")!
		.find(({ name }) => name === "Render threads");
	assert.deepEqual(thread?.model, model);
	assert.equal(threadGroups(source).get("working")![0]?.model, null);
});

it("knows the calls that would hold the orchestrator", () => {
	assert.equal(waitsForThread("spawn", { once: true }, tools), true);
	assert.equal(waitsForThread("send", { wait: true }, tools), true);
	assert.equal(waitsForThread("spawn", { wait: false }, tools), false);
	assert.equal(waitsForThread("other", { wait: true }, tools), false);
});

const url = (number: number) => `https://github.com/modem-dev/hunk/pull/${number}`;
const pull = (number: number, state: "open" | "merged" | "draft") => ({
	[url(number)]: { is: { state, checks: "passed", title: `Change ${number}` } as const, at: 1 as EpochMs },
});

it("puts a resting thread where it says, or under review while a pull request of its own is open", () => {
	const with_ = (outputs: (typeof source)["outputs"], pulls: (typeof source)["pulls"] = {}) =>
		[...threadGroups({ ...source, outputs, pulls })].flatMap(([group, threads]) =>
			threads.filter(({ name }) => name === "Test terminals").map(() => group),
		);
	assert.deepEqual(with_({ 4: { status: "ready", files: [], pulls: [] } }), ["ready"]);
	assert.deepEqual(with_({ 4: { status: "waiting", files: [], pulls: [url(1)] } }, pull(1, "open")), ["waiting"]);
	assert.deepEqual(with_({ 4: { files: [], pulls: [url(1)] } }, pull(1, "open")), ["ready"]);
	assert.deepEqual(with_({ 4: { files: [], pulls: [url(1)] } }, pull(1, "merged")), ["idle"]);
});

it("names up to two pull requests of a state and counts more", () => {
	const all = [1, 2].map((n) => ({ url: url(n), number: `${n}`, is: pull(n, "open")[url(n)]!.is }));
	const merged = [3, 4, 5].map((n) => ({ url: url(n), number: `${n}`, is: pull(n, "merged")[url(n)]!.is }));
	assert.deepEqual(
		pullGroups([...merged, ...all]).map(({ state, pulls }) => [state, pulls.length]),
		[
			["open", 1],
			["open", 1],
			["merged", 3],
		],
	);
});

it("finds the pull request gh opened, and no other address", () => {
	const answer = { output: [{ type: "text", text: `Creating…\n${url(12)}\nsee ${url(9)}/files` }] };
	assert.deepEqual(pullsIn("bash", { command: "git push && gh pr create --fill" }, answer), [url(12), url(9)]);
	assert.deepEqual(pullsIn("bash", { command: "gh pr list" }, answer), []);
	assert.deepEqual(pullsIn("read", { command: "gh pr create" }, answer), []);
});

it("reads GitHub's answer, whatever it holds", () => {
	const of = (answer: object) => pullNow(JSON.stringify(answer)).is;
	assert.deepEqual(of({ state: "OPEN", isDraft: false, title: "A", statusCheckRollup: [{ conclusion: "SUCCESS" }] }), {
		state: "open",
		checks: "passed",
		title: "A",
	});
	assert.equal(of({ state: "OPEN", isDraft: true }).state, "draft");
	assert.equal(
		of({ state: "OPEN", statusCheckRollup: [{ conclusion: "", status: "IN_PROGRESS" }] }).checks,
		"running",
	);
	assert.equal(
		of({ state: "OPEN", statusCheckRollup: [{ state: "SUCCESS" }, { conclusion: "FAILURE" }] }).checks,
		"failed",
	);
	assert.equal(of({ state: "MERGED" }).state, "merged");
	assert.equal(pullNow("not json").is.state, "unknown");
});

it("keeps threads to the machines the person ticked, and says which", () => {
	const workshop = { machine: "h", name: "workshop", folder: "/home/maya", vms: true } as Place;
	assert.equal(notHere("h", [workshop]), undefined);
	assert.match(notHere("mac", [workshop]) ?? "", /workshop: `location: \{ machine: "h", folder: "\/home\/maya" \}`/);
	assert.match(placeLine(workshop, 2), /\(2 open threads\)/);
});

it("finds a machine as Pi's spawn does: by id, else by a name only one has, as written", () => {
	const machines = [
		{ machine: "d", name: "This device" },
		{ machine: "w", name: "workshop" },
		{ machine: "t1", name: "twin" },
		{ machine: "t2", name: "twin" },
		{ machine: "x", name: "w" },
	];
	const found = (asked: string) => machineNamed(asked, machines);
	assert.equal(found("w"), "w", "an id wins over another machine's name");
	assert.equal(found("workshop"), "w");
	assert.equal(found("This device"), "d");
	assert.equal(found("t2"), "t2");
	assert.equal(found("twin"), undefined, "two have the name");
	for (const other of ["this device", "Workshop", " workshop", "nowhere", ""]) assert.equal(found(other), undefined);
	// A name no machine or several have is refused, with the ids to choose from.
	const place = { machine: "t1", name: "twin", folder: "/home/maya", vms: false } as Place;
	assert.match(notHere(found("twin"), [place]) ?? "", /machine: "t1"/);
});

it("counts the project's own machine as the only one ticked until the person changes that", () => {
	const machines = [
		{ machine: "d", name: "This device" },
		{ machine: "w", name: "workshop" },
	];
	// Wherever the project works, This device or not, by id or name.
	assert.equal(notOwn("d", "d", machines), undefined);
	assert.equal(notOwn("workshop", "w", machines), undefined);
	for (const [asked, own] of [
		["workshop", "d"],
		["This device", "w"],
		["nowhere", "d"],
	] as const) {
		assert.match(notOwn(asked, own, machines) ?? "", /only on its own machine[\s\S]*Machines tab/);
		assert.match(notOwn(asked, own, machines) ?? "", new RegExp(`machine: "${own}"`));
	}
	// Removed from Pi, or none: no other takes its place by itself.
	for (const own of ["gone", undefined])
		for (const asked of ["gone", "d", "workshop"])
			assert.match(notOwn(asked, own, machines) ?? "", /isn't in Pi[\s\S]*Machines tab/);
});

it("tells the orchestrator of an untouched project to stay on its own machine, and nobody else", () => {
	const context = { instructions: "", memory: "", places: [], own: "location: home", vm: false, pins: [], files: [] };
	const told = projectPrompt("orchestrator", context, tools);
	assert.match(told, /only on this project's own machine[\s\S]*`location: home`[\s\S]*Machines tab/);
	assert.doesNotMatch(told, /The person chose where threads run/);
	assert.match(projectPrompt("orchestrator", { ...context, own: undefined }, tools), /works on no machine/);
	assert.doesNotMatch(projectPrompt("thread", context, tools), /own machine/);
	const ticked = projectPrompt("orchestrator", { ...context, places: ["workshop: x"] }, tools);
	assert.match(ticked, /The person chose where threads run/);
	assert.doesNotMatch(ticked, /own machine/);
});

it("tells only a thread on a machine with VMs to use one, and only the orchestrator where to start threads", () => {
	const context = {
		instructions: "",
		memory: "",
		places: ["workshop: x"],
		own: "location: home",
		vm: true,
		pins: [],
		files: [],
	};
	assert.match(projectPrompt("thread", context, tools), /boxery lease acquire[\s\S]*boxery new/);
	assert.doesNotMatch(projectPrompt("thread", { ...context, vm: false }, tools), /boxery/);
	assert.doesNotMatch(projectPrompt("thread", context, tools), /workshop/);
	assert.match(projectPrompt("orchestrator", context, tools), /- workshop: x/);
	assert.doesNotMatch(projectPrompt("orchestrator", context, tools), /boxery/);
});

it("takes the first project made, in whatever order they are listed", () => {
	const [first, second] = [{ thing: "01a2be34-c510" }, { thing: "01a2be35-0001" }];
	assert.equal(firstProject([first, second]), first);
	assert.equal(firstProject([second, first]), first);
	assert.equal(firstProject([]), undefined);
});

it("knows which conversation a thread's name means, and which threads follow the main one", () => {
	const at = { machine: "w", folder: "/work" };
	const conversations = new Map([
		["1", {}],
		["2", { name: "Clips", archived: true as const }],
		["3", { name: "Clips", location: at }],
		["4", { name: "Notes", archived: true as const }],
		["5", { name: "Export" }],
	]);
	assert.equal(threadNow(conversations, "Clips"), "3");
	assert.equal(threadNow(conversations, "Notes"), "4");
	assert.equal(threadNow(conversations, "Nothing"), undefined);
	assert.equal(threadNow(conversations, undefined), undefined);
	assert.deepEqual(
		[...conversations].filter(([, choices]) => followsMain(choices)).map(([key]) => key),
		["5"],
	);
});

const pool = [
	{ provider: "anthropic" as ProviderId, model: "claude-sonnet-4-5" as ModelId },
	{ provider: "openai" as ProviderId, model: "gpt-5-mini" as ModelId },
];

it("takes a call's model from the pool, with the thinking level the orchestrator chose", () => {
	assert.deepEqual(fromPool({ provider: "openai", model: "gpt-5-mini", thinking: "xhigh" }, pool), {
		provider: "openai",
		model: "gpt-5-mini",
		thinking: "xhigh",
	});
	assert.deepEqual(fromPool({ provider: "anthropic", model: "claude-sonnet-4-5", thinking: "off" }, pool), {
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		thinking: "off",
	});
	// No thinking level, or one that isn't one: the orchestrator must choose the effort.
	assert.equal(fromPool({ provider: "openai", model: "gpt-5-mini" }, pool), undefined);
	assert.equal(fromPool({ provider: "openai", model: "gpt-5-mini", thinking: "turbo" }, pool), undefined);
	assert.equal(fromPool({ provider: "openai", model: "gpt-5", thinking: "high" }, pool), undefined);
	assert.equal(fromPool(null, pool), undefined);
	assert.equal(fromPool(undefined, pool), undefined);
	assert.equal(fromPool("openai/gpt-5-mini", pool), undefined);
});

it("says which models to choose from, and that the effort is the orchestrator's to choose", () => {
	assert.equal(poolWords(pool), "anthropic/claude-sonnet-4-5, openai/gpt-5-mini");
	const text = chooseModelText(pool);
	assert.match(text, /anthropic\/claude-sonnet-4-5, openai\/gpt-5-mini/);
	assert.match(text, /thinking level \(the effort: off, minimal, low, medium, high, xhigh, max\)/);
});

it("adds a model to the pool once, and removes one", () => {
	const added = { provider: "google" as ProviderId, model: "gemini-2.5-pro" as ModelId };
	assert.deepEqual(withModel(pool, { provider: "openai", model: "gpt-5-mini" }), pool);
	assert.deepEqual(withModel(pool, added), [...pool, added]);
	assert.deepEqual(withoutModel(pool, pool[0]!), [pool[1]]);
});

it("reads a stored model choice (one or a list) as the pool, without its thinking level", () => {
	const choice = { ...pool[0]!, thinking: "high" as const };
	assert.deepEqual(poolFromStored(null, 1), []);
	assert.deepEqual(poolFromStored(undefined, 1), []);
	assert.deepEqual(poolFromStored(choice, 1), [pool[0]]);
	assert.deepEqual(poolFromStored([choice, { ...pool[1]!, thinking: "low" as const }], 2), pool);
	assert.deepEqual(poolFromStored([choice, { ...choice, thinking: "low" as const }], 2), [pool[0]]);
	assert.deepEqual(poolFromStored("nonsense", 2), []);
	assert.equal(checkValue(ThreadPools, poolFromStored(choice, 1)), undefined);
});
