import { describe, expect, it } from "vitest";
import { parseTestOutput } from "./test-results.js";
import { domainAllowed, htmlToText } from "./builtin/research.js";
import { createAppJwt } from "./github.js";
import { generateKeyPairSync, createVerify } from "node:crypto";

describe("test output parser", () => {
  it("reads node:test summaries", () => {
    const out = "TAP version 13\nnot ok 2 - rounds totals\n# tests 3\n# pass 2\n# fail 1\n# skipped 0\n";
    expect(parseTestOutput(out, 1)).toMatchObject({
      framework: "node:test",
      passed: 2,
      failed: 1,
      failures: [{ name: "rounds totals" }],
    });
  });
  it("reads vitest, jest, pytest and go", () => {
    expect(parseTestOutput(" Tests  1 failed | 4 passed (5)\n", 1)).toMatchObject({
      framework: "vitest",
      passed: 4,
      failed: 1,
    });
    expect(parseTestOutput("Tests:       2 failed, 10 passed, 12 total\n", 1)).toMatchObject({
      framework: "jest",
      passed: 10,
      failed: 2,
    });
    expect(
      parseTestOutput(
        "FAILED tests/test_a.py::test_x - assert 1 == 2\n===== 1 failed, 3 passed in 0.2s =====\n",
        1,
      ),
    ).toMatchObject({
      framework: "pytest",
      passed: 3,
      failed: 1,
      failures: [{ name: "tests/test_a.py::test_x", message: "assert 1 == 2" }],
    });
    expect(
      parseTestOutput("--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.00s)\nFAIL\tpkg\t0.1s\n", 1),
    ).toMatchObject({ framework: "go", failed: 1 });
  });
  it("falls back to the exit code", () => {
    expect(parseTestOutput("weird", 2)).toMatchObject({ framework: "unknown", failed: 1 });
  });
});

describe("research safety", () => {
  it("matches allowlisted domains and subdomains only", () => {
    expect(domainAllowed("docs.python.org", ["python.org"])).toBe(true);
    expect(domainAllowed("evilpython.org", ["python.org"])).toBe(false);
  });
  it("strips scripts and markup", () => {
    expect(htmlToText("<p>Hello<script>alert(1)</script> <b>world</b></p>")).toBe("Hello world");
  });
});

describe("github app auth", () => {
  it("signs an RS256 app JWT", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwt = createAppJwt(
      "123",
      privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      1_000_000,
    );
    const [h, p, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(p!, "base64url").toString())).toEqual({
      iat: 999_940,
      exp: 1_000_540,
      iss: "123",
    });
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${p}`);
    expect(v.verify(publicKey, Buffer.from(s!, "base64url"))).toBe(true);
  });
});
