// Exercise the staged npm entry point over stdio. Only the child process
// preloads this file to replace the driver's network boundary.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import dmdb from "dmdb";

if (process.execArgv.includes(import.meta.url)) {
  const connection = {
    async close() {},
    async execute(sql, binds, options) {
      if (sql.includes("CURRENT_SCHEMA")) return { rows: [{ SCHEMA_NAME: "APP" }] };
      if (sql.includes("FROM ALL_USERS")) {
        return { rows: ["APP", "EMPTY", "BROKEN"].map((USERNAME) => ({ USERNAME })) };
      }
      if (sql.includes("FROM ALL_TABLES")) {
        if (binds.schema === "BROKEN") throw new Error("Catalog unavailable");
        return { rows: binds.schema === "APP" ? [{ TABLE_NAME: "Example" }] : [] };
      }
      if (sql === "SELECT LEVEL AS N FROM DUAL CONNECT BY LEVEL <= 101") {
        assert.equal(options.maxRows, 101);
        return { rows: Array.from({ length: 101 }, (_, i) => ({ N: i + 1 })) };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  dmdb.createPool = async () => ({ getConnection: async () => connection, async close() {} });
} else {
  const cwd = ".dameng-package";
  const pkg = JSON.parse(readFileSync(`${cwd}/package.json`, "utf8"));
  const client = new Client({ name: "dameng-package-check", version: pkg.version });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      "--import", import.meta.url, pkg.bin["dbhub-dameng"],
      "--transport", "stdio", "--config", "dbhub.dameng.toml.example",
    ],
    cwd,
    env: { DAMENG_DSN: "dameng://reader:example@db.invalid:5236/APP" },
  });
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: args });
    const payload = JSON.parse(result.content[0].text);
    assert.equal(payload.success, !result.isError);
    return payload;
  }
  const tables = (schema) => call("search_objects", { object_type: "table", detail_level: "names", limit: 1, schema });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["execute_sql", "search_objects"]);
    assert.deepEqual((await tables()).data.results, [{ schema: "APP", name: "Example" }]);
    assert.deepEqual((await tables("EMPTY")).data.results, []);
    assert.equal((await tables("BROKEN")).code, "SEARCH_ERROR");
    const select = await call("execute_sql", { sql: "SELECT LEVEL AS N FROM DUAL CONNECT BY LEVEL <= 101" });
    const [statement] = select.data.statements;
    assert.equal(statement.rows.length, 100);
    assert.equal(statement.truncated, true);
    assert.equal((await call("execute_sql", { sql: "BEGIN NULL; END;" })).code, "READONLY_VIOLATION");
    console.log(`Verified ${pkg.name}@${pkg.version} over MCP stdio (simulated DM8)`);
  } finally {
    await client.close();
  }
}
