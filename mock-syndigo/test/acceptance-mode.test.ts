import assert from "node:assert/strict";
import test from "node:test";
import { checkWriteModes } from "./e2e-transport.js";

test("disposable acceptance restores the initial setting after success or failure in either phase", async () => {
  for (const original of [true, false]) {
    for (const failed of [undefined, false, true]) {
      const switches: boolean[] = [];
      const check = async (enabled: boolean) => {
        if (failed === enabled) throw new Error("phase failed");
      };
      const run = checkWriteModes(original, async enabled => { switches.push(enabled); }, check);
      if (failed === undefined) await run;
      else await assert.rejects(run, /phase failed/);
      assert.deepEqual(switches, failed === false ? [false, original] : [false, true, original]);
    }
  }
});
