import assert from "node:assert/strict";
import { test } from "node:test";

import {
	ACTIVITY_CHANNELS,
	createActivityView,
	deriveActivity,
	type ActivitySnapshot,
} from "../extensions/lib/activity.ts";

function snapshot(overrides: Partial<ActivitySnapshot> = {}): ActivitySnapshot {
	return {
		run: false,
		bgRunning: 0,
		bgServices: 0,
		cronPending: 0,
		cronScheduled: 0,
		childrenWorking: 0,
		childrenLive: 0,
		...overrides,
	};
}

test("deriveActivity：三个派生字段的边界", () => {
	const idle = deriveActivity(snapshot());
	assert.deepEqual(
		{ oscWorking: idle.oscWorking, busyForCron: idle.busyForCron, taskWorking: idle.taskWorking, keepAlive: idle.keepAlive },
		{ oscWorking: false, busyForCron: false, taskWorking: false, keepAlive: false },
	);

	// 有限任务：working / cron / 保活都算
	const bgTask = deriveActivity(snapshot({ bgRunning: 1 }));
	assert.equal(bgTask.oscWorking, true);
	assert.equal(bgTask.busyForCron, true);
	assert.equal(bgTask.taskWorking, true);
	assert.equal(bgTask.keepAlive, true);

	// 长期服务：只保活，不参与 working
	const bgService = deriveActivity(snapshot({ bgServices: 1 }));
	assert.equal(bgService.oscWorking, false);
	assert.equal(bgService.busyForCron, false);
	assert.equal(bgService.taskWorking, false);
	assert.equal(bgService.keepAlive, true);

	// 待触发的 cron：进 working 与保活，但不是 cron 自己的唤醒门禁
	const cronPending = deriveActivity(snapshot({ cronPending: 1 }));
	assert.equal(cronPending.oscWorking, true);
	assert.equal(cronPending.busyForCron, false);
	assert.equal(cronPending.taskWorking, true);
	assert.equal(cronPending.keepAlive, true);

	// 未来排期：只保活
	const cronScheduled = deriveActivity(snapshot({ cronScheduled: 1 }));
	assert.equal(cronScheduled.oscWorking, false);
	assert.equal(cronScheduled.busyForCron, false);
	assert.equal(cronScheduled.taskWorking, false);
	assert.equal(cronScheduled.keepAlive, true);

	// 子代理：working 进 cron 门禁，但不进父代理 OSC
	const childWorking = deriveActivity(snapshot({ childrenWorking: 1, childrenLive: 1 }));
	assert.equal(childWorking.oscWorking, false);
	assert.equal(childWorking.busyForCron, true);
	assert.equal(childWorking.taskWorking, true);
	assert.equal(childWorking.keepAlive, true);

	// 活着的 idle 子代理：只保活
	const childIdle = deriveActivity(snapshot({ childrenLive: 1 }));
	assert.equal(childIdle.oscWorking, false);
	assert.equal(childIdle.busyForCron, false);
	assert.equal(childIdle.taskWorking, false);
	assert.equal(childIdle.keepAlive, true);
});

// ─── createActivityView：来源事件与 run 事件接线 ───

interface FakePi {
	on: (event: string, handler: (...args: unknown[]) => unknown) => () => void;
	events: {
		emit: (channel: string, data: unknown) => void;
		on: (channel: string, handler: (data: unknown) => void) => () => void;
	};
}

function fakePi(): { pi: FakePi; emit: (event: string) => void; helloCount: () => number } {
	const handlers = new Map<string, Set<(...args: unknown[]) => unknown>>();
	const eventHandlers = new Map<string, Set<(data: unknown) => void>>();
	let hellos = 0;
	const events = {
		emit(channel: string, data: unknown) {
			if (channel === ACTIVITY_CHANNELS.hello) hellos += 1;
			for (const handler of eventHandlers.get(channel) ?? []) handler(data);
		},
		on(channel: string, handler: (data: unknown) => void) {
			const set = eventHandlers.get(channel) ?? new Set();
			eventHandlers.set(channel, set);
			set.add(handler);
			return () => set.delete(handler);
		},
	};
	const pi: FakePi = {
		on(event, handler) {
			const set = handlers.get(event) ?? new Set();
			handlers.set(event, set);
			set.add(handler);
			return () => set.delete(handler);
		},
		events,
	};
	return {
		pi,
		emit(event) {
			for (const handler of handlers.get(event) ?? []) handler({});
		},
		helloCount: () => hellos,
	};
}

test("createActivityView：run 事件、来源快照、hello 与 onChange", () => {
	const fake = fakePi();
	const view = createActivityView(fake.pi as never);
	const seen: string[] = [];
	const off = view.onChange((state) => {
		seen.push(`${state.run}/${state.bgRunning}/${state.bgServices}/${state.cronPending}/${state.cronScheduled}/${state.childrenWorking}/${state.childrenLive}`);
	});

	// onChange 立即回调当前状态
	assert.deepEqual(seen, ["false/0/0/0/0/0/0"]);

	fake.emit("agent_start");
	assert.equal(view.state.run, true);
	assert.equal(view.state.oscWorking, true);
	fake.emit("agent_settled");
	assert.equal(view.state.run, false);

	fake.pi.events.emit(ACTIVITY_CHANNELS.bg, { running: 2, services: 1 });
	assert.equal(view.state.bgRunning, 2);
	assert.equal(view.state.bgServices, 1);

	fake.pi.events.emit(ACTIVITY_CHANNELS.cron, { pending: 1, scheduled: 3 });
	assert.equal(view.state.cronPending, 1);
	assert.equal(view.state.cronScheduled, 3);

	fake.pi.events.emit(ACTIVITY_CHANNELS.children, { working: 1, live: 2 });
	assert.equal(view.state.childrenWorking, 1);
	assert.equal(view.state.childrenLive, 2);

	fake.emit("session_start");
	assert.equal(fake.helloCount(), 1);

	off();
	view.dispose();
});

test("createActivityView：非法计数归零，监听器抛错不拖累其它监听器", () => {
	const fake = fakePi();
	const view = createActivityView(fake.pi as never);
	const seen: number[] = [];
	const offBad = view.onChange(() => {
		throw new Error("boom");
	});
	const offGood = view.onChange((state) => {
		seen.push(state.bgRunning);
	});

	fake.pi.events.emit(ACTIVITY_CHANNELS.bg, { running: -5, services: Number.NaN });
	assert.equal(view.state.bgRunning, 0);
	assert.equal(view.state.bgServices, 0);
	fake.pi.events.emit(ACTIVITY_CHANNELS.bg, { running: 1, services: 0 });
	assert.equal(view.state.bgRunning, 1);
	assert.deepEqual(seen, [0, 1]);

	offBad();
	offGood();
	view.dispose();
});
