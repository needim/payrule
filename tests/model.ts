import {
	host,
	test,
	type Choice,
	type Host,
	type Test,
} from "@anomaly/tear/mbt";

export type Model<S, A> = Test<
	A,
	undefined,
	{ app: Host<S, A, void, undefined> }
> & {
	replay(actions: readonly A[]): Promise<void>;
};

// Keep the action language independent of Tear's random draws. A minimized
// failure can be replayed even after the choices and their weights change.
export function model<S, A>(spec: {
	id: string;
	maxSteps: number;
	open(this: void): S;
	choices(state: S): Choice<A>[];
	act(this: void, state: S, action: A): void | Promise<void>;
	check(state: S): void | Promise<void>;
}): Model<S, A> {
	const app = host<S, A, void, undefined>({ open: spec.open, act: spec.act });
	const t = test<A, undefined, { app: typeof app }>({
		id: spec.id,
		maxSteps: spec.maxSteps,
		hosts: { app },
		choices: (w) => spec.choices(w.apps.app),
		act(w, action) {
			w.hosts.app.send(action);
		},
		check: (w) => spec.check(w.apps.app),
	});
	return {
		...t,
		async replay(actions: readonly A[]) {
			const state = spec.open();
			await spec.check(state);
			for (const action of actions) {
				await spec.act(state, action);
				await spec.check(state);
			}
		},
	};
}
