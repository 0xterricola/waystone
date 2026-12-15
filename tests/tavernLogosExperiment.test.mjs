import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  "src/tavern/logosExperiment.ts", "utf8"
);

const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
}).outputText;

const { resolveLogosExperiment: resolve } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`
);

const address =
  "/dns4/localhost/tcp/18000/wss/p2p/" +
  "16Uiu2HAm3WxxKewEtuz7BgEKEiqTXCokfsDTAxfCaANNyShBgbu2";

test("production always disables experimental transport", () => {
  assert.equal(resolve(false, address), null);
  assert.equal(resolve(false, "invalid"), null);
});

test("development requires explicit configuration", () => {
  assert.equal(resolve(true, undefined), null);
  assert.equal(resolve(true, ""), null);
});

test("local WSS endpoint enables isolated Logos configuration", () => {
  const config = resolve(true, address);

  assert.deepEqual(config, {
    address,
    clusterId: 42,
    shardCount: 8
  });

  assert.equal(Object.isFrozen(config), true);
});

test("rejects unsupported and nonlocal endpoints", () => {
  for (const invalid of [
    address.replace("localhost", "example.com"),
    address.replace("localhost", "localhost.example.com"),
    address.replace("/wss/", "/ws/"),
    address.replace("18000", "443"),
    address.split("/p2p/")[0],
    address + "/p2p-circuit",
    address + "\n",
    42,
    {}
  ]) {
    assert.throws(() => resolve(true, invalid));
  }
});
