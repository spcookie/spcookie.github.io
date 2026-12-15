'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { canonical } = require('../lib/stats-path');
const { makeHandler } = require('../lib/stats-server');
const { setBaselines } = require('../lib/stats-db');
const { parseSnapshot } = require('../tools/import-stats');
const history = require('../lib/stats-history.json');
const pages = require('../lib/stats-pages.json');
const article = '/trading/ict-price-action/';
const config = { VERCEL_ENV: 'production', DATABASE_URL: 'mock' };

async function call(handler, {path = article, method = 'POST', cookie, id = randomUUID(), headers = {}} = {}) {
  const req = {
    method, query: { path }, body: { path, eventId: id },
    headers: { host: 'blog.test', origin: 'https://blog.test', 'content-type': 'application/json', cookie, ...headers }
  };
  const res = {
    headers: {}, setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(value) { this.value = value; }, end() {}
  };
  await handler(req, res);
  return res;
}

test('path aliases converge, unrelated paths cannot become counters', () => {
  assert.equal(canonical(article + 'index.html?mode=read#title'), article);
  assert.equal(canonical(article.slice(0,-1)), article);
  assert.equal(canonical('/index.html'), '/');
  assert.equal(canonical('/tags/%E6%B5%8B%E8%AF%95/'), '/tags/测试/');
  for (const s of ['https://example.com/', '//example.com', '/%ZZ', '/a/../', '/%2e%2e/', '/a%2fb']) {
    assert.equal(canonical(s), null);
  }
  assert.equal(pages[article], 'post');
  assert.equal(pages['/'], 'page');
  assert.equal(pages['/404.html'], undefined);
  assert.equal(typeof require('../api/stats'), 'function');
});

test('reject foreign, invalid, automated and preview requests before database access', async () => {
  let calls = 0;
  const handler = env => makeHandler({ pages, env, connect() { calls++; throw Error(); } });
  const production = handler(config);
  for (const [args, expected] of [
    [{headers:{origin:'https://foreign.test'}},403],
    [{headers:{'sec-fetch-site':'cross-site'}},403],
    [{headers:{'content-type':'text/plain'}},415],
    [{headers:{'user-agent':'Googlebot/1.0'}},204],
    [{path:'/unknown/'},404], [{id:'invalid'},400], [{method:'DELETE'},405]
  ]) assert.equal((await call(production,args)).code,expected);
  for(const env of [{...config, VERCEL_ENV:'preview'},{}]) {
    assert.equal((await call(handler(env))).code,503);
  }
  assert.equal(calls,0);
});

test('actual PostgreSQL transactions: bootstrap, UV, PV, retry, concurrent writes, history and rollbacks', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const run = queries => db.transaction(async tx => {
    const rows = [];
    for(const [q,p] of queries) rows.push((await tx.query(q,p)).rows);
    return rows;
  });
  const handler = makeHandler({pages, env:config, connect:()=>run});
  const initial = history.sitePv, prev = history.posts[article] || 0;
  const get = async path => (await call(handler,{path,method:'GET'})).value;
  assert.deepEqual(await get('/'),{sitePv:String(initial),siteUv:'0',postPv:null});
  const id=randomUUID();
  const first = await call(handler,{id});
  assert.equal(first.code,200);
  assert.match(first.headers['Set-Cookie'],/^__Host-blog-visitor=[0-9a-f]{64};.*Secure; HttpOnly; SameSite=Lax/);
  assert.match(first.headers['Cache-Control'],/no-store/);
  const cookie=first.headers['Set-Cookie'].split(';')[0];
  assert.deepEqual(first.value,{sitePv:String(initial+1),siteUv:'1',postPv:String(prev+1)});
  assert.deepEqual((await call(handler,{cookie,id})).value,first.value);
  const home = await call(handler,{cookie,path:'/index.html'});
  assert.deepEqual(home.value,{sitePv:String(initial+2),siteUv:'1',postPv:null});
  assert.equal(home.headers['Set-Cookie'],undefined);
  const batch = await Promise.all(Array.from({length:6},()=>call(handler,{cookie,path:article+'?mode=read#x'})));
  assert.ok(batch.every(r=>r.code===200));
  await call(handler,{path:'/archives/'});
  assert.deepEqual(await get(article),{sitePv:String(initial+9),siteUv:'2',postPv:String(prev+7)});
  const visitors = (await db.query('SELECT digest FROM blog_visitors')).rows;
  assert.equal(visitors.length,2);
  assert.ok(visitors.every(row=>row.digest!==cookie.split('=')[1]));
  const seed = parseSnapshot({sitePv:9999,oldUv:500,posts:{[article]:50}});
  await setBaselines(run,seed);
  await setBaselines(run,seed);
  assert.deepEqual(await get(article),{sitePv:'10008',siteUv:'2',postPv:'57'});
  await assert.rejects(setBaselines(run,{'@site':8000,[article]:-1}));
  assert.equal((await get(article)).sitePv,'10008');
  assert.throws(()=>parseSnapshot({posts:{'/404.html':200}}));
  await db.exec("UPDATE blog_events SET created_at=now()-interval '25 hours'");
  await call(handler,{cookie});
  assert.equal((await db.query('SELECT count(*) AS n FROM blog_events')).rows[0].n,1);
});

test('client reports once on first visibility, renders zero, skips file previews', async () => {
  const code=readFileSync(require.resolve('../source/js/blog-stats.js'),'utf8');
  const calls=[], nodes=['sitePv','siteUv','postPv'].map(blogStat=>({dataset:{blogStat},textContent:'—'}));
  const document={
    visibilityState:'hidden',
    addEventListener(type,fn){ this.callback=fn; },
    removeEventListener(){ this.callback=null; },
    querySelectorAll(){return nodes;}
  };
  const location={protocol:'https:',pathname:article};
  const context={crypto:{randomUUID},document,location,fetch:async(url,options)=>{
    calls.push([url,options]);return {ok:true,status:200,json:async()=>({sitePv:'111',siteUv:1,postPv:0})};
  }};
  runInNewContext(code,context);
  assert.equal(calls.length,0);
  document.visibilityState='visible';
  await document.callback();
  assert.equal(document.callback,null);
  assert.deepEqual(nodes.map(n=>n.textContent),['111','1','0']);
  assert.equal(calls[0][0],'/api/stats');
  assert.equal(JSON.parse(calls[0][1].body).path,article);
  location.protocol='file:';
  runInNewContext(code,context);
  assert.equal(calls.length,1);
});
