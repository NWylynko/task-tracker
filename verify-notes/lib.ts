import { createHash, randomBytes, randomInt } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { chromium, type Browser, type Page } from "@playwright/test";
export const S=process.env.VERIFY_DIR!; export const SHOTS=S+"/shots";
export const BASE="http://localhost:3000";
const CB="http://localhost:47011/callback", TOK=S+"/token.json";
export const launch=()=>chromium.launch({executablePath:"/usr/bin/chromium",args:["--no-sandbox"]});
export async function ctx(b:Browser,o:any={}){ const c=await b.newContext({viewport:{width:o.width??1280,height:o.height??844},colorScheme:o.scheme??"light",hasTouch:!!o.touch,isMobile:!!o.touch,...o.extra});
 const p=await c.newPage(); const log:string[]=[]; (p as any).log=log;
 p.on("pageerror",e=>log.push("PAGEERROR "+e.message.slice(0,300))); p.on("console",m=>{if(m.type()==="error")log.push("CONSOLE "+m.text().slice(0,300))}); p.on("dialog",d=>{log.push("DIALOG!!! "+d.message());void d.dismiss()}); return p;}
export async function agent(name="verifier"){
 if(!existsSync(TOK)){
  const b=await launch(); try{
  const r=await (await fetch(BASE+"/api/auth/oauth2/register",{method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":`10.1.2.${randomInt(250)}`},body:JSON.stringify({client_name:"Verify Agent",redirect_uris:[CB],token_endpoint_auth_method:"none",grant_types:["authorization_code","refresh_token"],response_types:["code"]})})).json() as any;
  const v=randomBytes(32).toString("base64url"); const u=new URL(BASE+"/api/auth/oauth2/authorize"); u.search=new URLSearchParams({response_type:"code",client_id:r.client_id,redirect_uri:CB,code_challenge:createHash("sha256").update(v).digest("base64url"),code_challenge_method:"S256",state:"s",scope:"offline_access",resource:BASE+"/mcp"}).toString();
  const a=await ctx(b); await a.route(CB+"**",x=>x.fulfill({contentType:"text/html",body:"ok"})); await a.goto(u.toString()); const code=(await a.getByTestId("connect-code").textContent())!;
  const p=await ctx(b); await p.goto(BASE+"/settings"); const g=p.getByRole("region",{name:"Agents"}); await g.getByLabel("Connection code").fill(code); await g.getByRole("button",{name:"Continue"}).click(); const f=g.getByRole("form",{name:"Approve connection"}); await f.getByLabel("Connection name").fill(name); await f.getByRole("button",{name:"Approve"}).click();
  await a.waitForURL(/47011\/callback\?/); const c=new URL(a.url()).searchParams.get("code")!;
  const t=await (await fetch(BASE+"/api/auth/oauth2/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",code:c,redirect_uri:CB,client_id:r.client_id,code_verifier:v,resource:BASE+"/mcp"}).toString()})).json(); writeFileSync(TOK,JSON.stringify(t));
  }finally{await b.close()} }
 const t=JSON.parse(readFileSync(TOK,"utf8")); const c=new Client({name:"v",version:"1"}); await c.connect(new StreamableHTTPClientTransport(new URL(BASE+"/mcp"),{requestInit:{headers:{authorization:`Bearer ${t.access_token}`}}}) as any);
 const call=async(n:string,args:any)=>{const r:any=await c.callTool({name:n,arguments:args}); if(r.isError) throw new Error(n+": "+JSON.stringify(r.content).slice(0,600)); return r.structuredContent??JSON.parse(r.content[0].text)};
 return {call,close:()=>c.close(),token:t.access_token,client:c};
}
export const shot=(p:Page,n:string,full=false)=>p.screenshot({path:`${SHOTS}/${n}.jpg`,type:"jpeg",quality:60,fullPage:full});
export const sideways=(p:Page)=>p.evaluate(()=>[document.documentElement.scrollWidth,innerWidth]);
