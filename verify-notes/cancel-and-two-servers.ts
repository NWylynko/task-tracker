import {agent,launch,ctx,shot,BASE} from "./lib"; import {execSync} from "node:child_process"; import sharp from "sharp"; import {createHash} from "node:crypto";
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex").slice(0,12); const q=(s:string)=>execSync(`docker exec tt-postgres-1 psql -U tracker -d v_final -Atc "${s}"`).toString().trim();
const chunks=()=>execSync(`docker exec tt-s3-1 sh -c 'find /data -path "*uploads/*" -type f | wc -l'`).toString().trim();
const w=1700,h=1800; const raw=Buffer.alloc(w*h*3); for(let i=0;i<raw.length;i++)raw[i]=Math.random()*256; const big=await sharp(raw,{raw:{width:w,height:h,channels:3}}).png({compressionLevel:0}).toBuffer(); console.log("big",big.length);
const a=await agent(); const {key}=await a.call("create_item",{project:"UPL",title:"Two servers",type:"bug",description:"Has a description"});
const b=await launch(); const p=await ctx(b); p.setDefaultTimeout(12000);
try{
// cancel 1: description editor
await p.goto(`${BASE}/${key}`); await p.getByRole("button",{name:"Edit description"}).click(); let n=0,go:any; let held=new Promise(r=>go=r);
await p.route("**/api/uploads/**",async r=>{ if(r.request().method()==="PUT"&&++n===2){go();await new Promise(x=>setTimeout(x,2500));} await r.continue().catch(()=>{})});
const methods:string[]=[]; p.on("response",r=>{if(r.url().includes("/api/uploads"))methods.push(r.request().method()+r.status())});
await p.getByTestId("attach-input").first().setInputFiles([{name:"half.png",mimeType:"image/png",buffer:big}]); await held;
console.log("mid: sessions",q("select count(*) from upload_sessions"),"chunks",chunks()); await shot(p,"t42-uploading");
await p.getByRole("button",{name:"Cancel",exact:true}).first().click(); await p.waitForTimeout(500); const dlg=p.getByRole("alertdialog"); if(await dlg.count()){console.log("dialog:",(await dlg.innerText()).replace(/\n/g," | ")); await dlg.getByRole("button").last().click();}
await p.waitForTimeout(4000); console.log("canceled: sessions",q("select count(*) from upload_sessions"),"chunks",chunks(),"half.png attached",q("select count(*) from attachments where filename='half.png'"),methods); await p.unroute("**/api/uploads/**");
// cancel 2: new item dialog
n=0; held=new Promise(r=>go=r); await p.route("**/api/uploads/**",async r=>{ if(r.request().method()==="PUT"&&++n===2){go();await new Promise(x=>setTimeout(x,2500));} await r.continue().catch(()=>{})});
await p.goto(BASE+"/projects/UPL"); await p.getByRole("button",{name:"New item"}).click(); const d=p.getByRole("dialog"); await d.getByLabel("Title").fill("x"); await d.getByTestId("attach-input").setInputFiles([{name:"half2.png",mimeType:"image/png",buffer:big}]); await held; await p.keyboard.press("Escape"); await p.waitForTimeout(600); if(await p.getByRole("alertdialog").count()){console.log("dialog:",(await p.getByRole("alertdialog").innerText()).replace(/\n/g," | ")); await p.getByRole("alertdialog").getByRole("button").last().click();}
await p.waitForTimeout(4000); console.log("dialog closed:",await d.count()===0,"sessions",q("select count(*) from upload_sessions"),"chunks",chunks(),"half2",q("select count(*) from attachments where filename='half2.png'")); await p.unroute("**/api/uploads/**");
}catch(e:any){console.log("CANCEL TEST ERR",e.message.slice(0,500))}
// two servers, browser: alternate every upload request
let i=0; const route:string[]=[]; await p.route("**/api/uploads**",async r=>{const port=3000+(i++%2); route.push(r.request().method()+"→"+port); const res=await r.fetch({url:r.request().url().replace(":3000",":"+port)}); route[route.length-1]+=" "+res.status(); await r.fulfill({response:res});});
for(let k=0;k<4;k++){ await p.goto(`${BASE}/${key}`); const box=p.getByRole("textbox",{name:"Comment",exact:true}); await p.getByRole("region",{name:"Activity"}).getByTestId("attach-input").last().setInputFiles([{name:`two${k}.png`,mimeType:"image/png",buffer:big}]); try{await p.waitForFunction(()=>[...document.querySelectorAll("textarea")].some(t=>/attachments\//.test(t.value))); const id=(await box.inputValue()).match(/\/attachments\/[0-9a-f-]+/)![0]; const got=await (await p.request.get("http://localhost:300"+(k%2)+id)).body(); console.log("web",k,"identical",sha(got)===sha(big));}catch(e:any){console.log("web",k,"FAILED",e.message.slice(0,100))} i++; }
console.log(route.join(", "));
// two servers, MCP create_upload
for(let k=0;k<4;k++){ const u=await a.call("create_upload",{key,filename:`mcp${k}.png`,contentType:"image/png",size:big.length}); let last:any; const seq:string[]=[]; for(let o=0,c=0;o<big.length;o+=u.chunkSize,c++){const part=big.subarray(o,o+u.chunkSize); const port=3000+((c+k)%2); const url=new URL(u.url); url.port=String(port); url.searchParams.set("offset",String(o)); const r=await fetch(url,{method:"PUT",headers:{"X-Upload-Token":u.header.value,"X-Chunk-Length":String(part.length),"content-type":"application/octet-stream"},body:part}); last=await r.json(); seq.push(port+":"+r.status);} console.log("mcp",k,seq.join(" "),last.done,last.error??""); }
console.log("end sessions",q("select count(*) from upload_sessions"),"chunks",chunks(),"attachments",q("select count(*) from attachments"),(p as any).log);
await b.close(); await a.close(); process.exit(0);
