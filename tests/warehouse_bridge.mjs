// By default the local replica runs alone. --peer additionally reads 17's pure module.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { reconcileFiles } from "./rice-reconcile.mjs";
const source = String.raw`
import csv,io,server,fulfillment as f,demo,tempfile,json,sys,zipfile
sys.path.insert(0, "tests")
from demo_session import running_demo
from pathlib import Path

def file(s,n,k="order"):
    return dict(name=n+".csv",rows=list(csv.reader(io.StringIO(f.export(s,k).decode("utf-8-sig")))))

Path(".local").mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir=".local") as d:
    server.DATA=Path(d)
    demo.seed()
    with server.database() as db:
        s=server.create(db,"测试学校")
        server.ingest(db,s,"西红柿20斤")
        server.change(db,s,dict(action="confirm"))
        early=file(s,"early")
        server.save(db,s,*f.prepare(db,s,dict(owner="模拟计调",free={"1":20},revision=f.revision(db),due="2026-12-20T09:00")))
        def act(op,**kw):
            server.save(db,s,*f.step(db,s,dict(line="1",op=op,note="模拟核对",**kw)))
        act("pick",qty=15)
        pair=dict(before=file(s,"A"))
        pair["prep"]=file(s,"P","prep")
        act("amend",qty=12)
        act("approve",back=3)
        pair["after"]=file(s,"B")
        assert f.inventory(db)["YL-0101"]["free"]==8
        assert s["plan"]["lines"][0]["picked"]==12
        s=server.load(db,2)
        mixed=dict(before=file(s,"1"),prep=file(s,"3","prep"))
        server.save(db,s,*f.step(db,s,dict(line="10",op="pick",qty=1,note="模拟拣货")))
        mixed["after"]=file(s,"2")

with running_demo() as api:
    s=api.step(api.plan(api.rice(),90),"pick",80)
    s=api.message(s,"总量改成 70","rice-total-1")
    s=api.update(s,"action",action="resolve_link",mid=3,line="1",unit="袋",decision="apply")
    s=api.step(s,"approve",back=10)
    raw=api.call(f"comparison?id={s['id']}&v={s['version']}")
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        rice={name.split("-")[0]:dict(name=name,rows=list(csv.reader(io.StringIO(
            z.read(name).decode("utf-8-sig"))))) for name in z.namelist()}
    print(json.dumps([pair,mixed,rice,dict(pair,before=early),
                      dict(rice,before=rice["after"],after=rice["before"]),
                      dict(rice,prep=mixed["prep"]),dict(rice,after=rice["before"])]))
`;
const cases = JSON.parse(
  execFileSync(process.platform === "win32" ? "python" : "python3", ["-X", "utf8", "-c", source], { encoding: "utf8", env: { ...process.env, WECHAT_CLI_PYTHON: "", PYTHONUTF8: "1" } }),
);
const results = cases.map(reconcileFiles);
const absent = structuredClone(cases[2]);
absent.prep.rows = [absent.prep.rows[0]];
const zero = structuredClone(cases[2]);
zero.prep.rows[1][zero.prep.rows[0].indexOf("已拣数量")] = "0";
const noTicket = reconcileFiles(absent);
const recordedZero = reconcileFiles(zero);
assert.equal(noTicket.lines[0].blocked, false);
assert.equal(noTicket.lines[0].toPick, 70);
assert.equal(recordedZero.lines[0].blocked, false);
assert.equal(recordedZero.lines[0].toPick, 70);
for (const result of results.slice(0, 3)) {
  assert.equal(result.blocked, false, result.issues.join("; "));
  assert.deepEqual(result.versions.before, result.versions.prep);
  for (const line of result.lines)
    assert.equal(line.blocked, false, line.issues.join("; "));
}
const first = results[0].lines[0];
assert.deepEqual([first.keep, first.toReturn, first.toPick], [12, 3, 0]);
assert.equal(results[1].lines.length, 4);
const rice = results[2].lines[0];
assert.deepEqual([rice.keep, rice.toReturn, rice.toPick], [70, 10, 0]);
for (const [index, reason] of [[3,/备货版本/],[4,/早于/],[5,/订单号/],[6,/版本相同/]]) {
  assert.equal(results[index].blocked, true);
  assert.match(results[index].issues.join(" "), reason);
  for (const l of results[index].lines) assert.deepEqual([l.keep,l.toReturn,l.toPick],[0,0,0]);
}
const hash = url => createHash("sha256").update(readFileSync(url)).digest("hex");
console.log("01 replica", hash(new URL("./rice-reconcile.mjs", import.meta.url)));
console.log("Keep/return/pick 12/3/0, mixed 4 lines, rice", results[2].orderId,
  results[2].versions, "70/10/0. Wrong prep, reversed, wrong order and duplicate version blocked.");
const index = process.argv.indexOf("--peer");
if (index >= 0) {
  const url = pathToFileURL(process.argv[index + 1]);
  console.log("17 source", hash(url));
  const peer = await import(url.href);
  assert.deepEqual(cases.map(peer.reconcileFiles), results);
  assert.deepEqual(peer.reconcileFiles(zero), recordedZero);
  const missing = peer.reconcileFiles(absent).lines[0];
  console.log("8 offline cases match, including explicit 0. No services contacted.");
  console.log("Missing ticket: 01 replica toPick=70; 17 blocked=", missing.blocked, missing.issues);
  if (missing.blocked) assert.equal(missing.toPick, 0);
  else assert.deepEqual(peer.reconcileFiles(absent), noTicket);
  if (typeof peer.checkStockDiff === "function") {
    const line = peer.reconcileFiles(cases[2]).lines[0];
    peer.checkStockDiff(line);
    assert.throws(() => peer.checkStockDiff({ ...line, toReturn: 9 }), /凭证|数量/);
    console.log("17 only: recomputed original tickets and rejected changing return from 10 to 9.");
  } else console.log("17 does not export checkStockDiff. Skipped independent line validation.");
} else console.log("17 source comparison not requested, local replica only.");
