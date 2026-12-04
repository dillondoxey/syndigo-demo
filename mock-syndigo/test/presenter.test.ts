import assert from "node:assert/strict";
import test from "node:test";
import { localPresenter } from "../src/auth.js";

test("presenter writes require both a loopback peer and a local Host", () => {
  assert.ok(localPresenter("::ffff:127.0.0.1", "127.0.0.1:4010"));
  assert.ok(localPresenter("::1", "[::1]:4010"));
  assert.ok(localPresenter("127.0.0.1", "localhost"));
  assert.equal(localPresenter("192.0.2.10", "localhost"), false);
  assert.equal(localPresenter("127.0.0.1", "presenter.example"), false);
});
