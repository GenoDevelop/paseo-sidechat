const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { agentId, message } = require("./harness.cjs");
const { Sessions } = require("../server/sessions.ts");

// Exercise both real pipe boundaries without credentials or network. In this fixture
// the worker runs node.exe with "app-server" as argv[1], resolved under our cwd.
test(
  "Native process boundary accepts only one turn and preserves the reply after worker eviction",
  { timeout: 14000 },
  async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "sidechat-loopback-"));
    const exe = process.env.PASEO_SIDECHAT_CODEX_EXE;
    const sessions = new Sessions();
    const file = path.join(cwd, "app-server");
    const fixture = `
 const lines=require('node:readline').createInterface({input:process.stdin});
 const out=m=>process.stdout.write(JSON.stringify(m)+'\\n');
 const event=(method,params)=>out({method,params:{threadId:'fork',...params}});
 let turns=0;
 lines.on('line',line=>{
   const {id,method,params}=JSON.parse(line);
   if(!id)return;
   if(method==='thread/fork')return out({id,result:{thread:{id:'fork',ephemeral:true,path:null}}});
   if(method==='turn/start'){
     if(++turns>1 || params.threadId!=='fork' || params.input[0].text!=='first')process.exit(1);
     out({id,result:{turn:{id:'t'}}});
     event('item/agentMessage/delta',{turnId:'t',itemId:'m',delta:'OK'});
     event('turn/completed',{turn:{id:'t',status:'completed'}});
     return;
   }
   out({id,result:{}});
 });
 `;
    try {
      await fs.writeFile(file, fixture);
      process.env.PASEO_SIDECHAT_CODEX_EXE = process.execPath;
      const book = sessions.book({ agentId, token: sessions.join(agentId) });
      const post = () =>
        sessions.act(book, "one", "once", message("first"), async () => ({
          thread: "source",
          cwd,
          model: "fixture",
        }));
      assert.equal((await post()).code, "ok");
      const row = book.chats.get("one");
      const until = Date.now() + 3000;
      while (row.view.phase !== "ready" && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
      assert.equal(row.view.outcome, "completed");
      assert.equal((await post()).code, "ok");
      sessions.maintenance(Date.now() + 1300000);
      assert.equal(row.view.expired, "idle");
      assert.deepEqual(
        row.view.messages.map((m) => m.text),
        ["first", "OK"],
      );
    } finally {
      await sessions.shutdown();
      if (exe === undefined) delete process.env.PASEO_SIDECHAT_CODEX_EXE;
      else process.env.PASEO_SIDECHAT_CODEX_EXE = exe;
      await fs.unlink(file);
      await fs.rmdir(cwd);
    }
  },
);
