import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from '../src/server/server.mjs';
import {newRule,CLIENTS,UI_CLIENTS} from '../src/shared/model.js';
import {presetUrl} from '../src/utils/presets.js';
import {compile,compileSection,validateEditor} from '../src/shared/compiler.js';
import {syncSectionToConfig} from '../src/shared/section-sync.js';
import {createPreset} from '../src/server/presets.mjs';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {serviceError} from '../src/server/publications.mjs';
import {parseUpstream,compilePublished} from '../src/server/subscriptions.mjs';

const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port)));
const close=async(...servers)=>{for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
const post=(url,data,headers={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});

test('static presets directory serves all client presets while legacy default-template API is removed',async()=>{
  const app=createServer({sqlitePath:':memory:',staticDir:path.resolve('public')}),url=await listen(app);
  try{
    assert.ok(!('surge' in CLIENTS));
    const legacy=await fetch(url+'/api/default-template?client=clash&mode=simple');
    assert.equal(legacy.status,404);
    assert.equal(presetUrl('singbox-lx','routing'),'/presets/singbox-routing.json');
    assert.equal(presetUrl('singbox-lx','simple'),'/presets/singbox-simple.json');
    assert.ok(createPreset('singbox-lx','routing').lx && typeof createPreset('singbox-lx','routing').lx === 'object');
    for(const client of Object.keys(UI_CLIENTS))for(const mode of ['routing','simple']){
      const response=await fetch(url+'/presets/'+client+'-'+mode+'.json');
      const data=await response.json();
      assert.equal(response.status,200,client+' '+mode);
      assert.equal(data.templateId,mode);
      assert.equal(data.templateName, mode === "routing" ? "完整分流+去广告" : "默认分流");
    }
    for(const mode of ['client-tun','server-reality','server-xhttp','server-hysteria2','server-ss2022']){
      const response=await fetch(url+'/presets/xray-'+mode+'.json');
      const data=await response.json();
      assert.equal(response.status,200,'xray '+mode);
      assert.equal(data.templateId,mode);
      assert.ok(data.templateName,'xray '+mode+' templateName');
    }
  }finally{await close(app);}
});

test('frontend-migrated compile, section-sync, validate-editor, and preview endpoints are removed from server',async()=>{
  const app=createServer({sqlitePath:':memory:'}),url=await listen(app);
  const config=createPreset('clash','simple');
  try{
    for(const [route,payload] of [
      ['/api/compile',{client:'clash',config}],
      ['/api/compile-section',{client:'clash',section:'dns',config}],
      ['/api/apply-section',{client:'clash',section:'general',text:'log-level: info\n',config}],
      ['/api/validate-editor',{client:'clash',scope:'preview',text:'{}'}],
      ['/api/preview',{client:'clash',config,sources:[]}],
    ]){
      const res=await post(url+route,payload);
      assert.equal(res.status,404,route);
    }
  }finally{await close(app);}
});

test('repository browser descends into indexed folders without retrieving rule contents',async()=>{
  const {listRepository}=await import('../src/server/repositories.mjs');
  const original=globalThis.fetch,seen=[];
  globalThis.fetch=async input=>{
    const url=new URL(input);seen.push(url.toString());let tree;
    if(url.pathname.endsWith('/git/trees/meta'))tree=[{path:'geo',type:'tree',sha:'geo'},{path:'asn',type:'tree',sha:'asn'}];
    else if(url.pathname.endsWith('/git/trees/geo'))tree=[{path:'geosite',type:'tree',sha:'geosite'},{path:'geoip',type:'tree',sha:'geoip'}];
    else if(url.pathname.endsWith('/git/trees/geosite'))tree=[{path:'google.mrs',type:'blob',size:12},{path:'youtube.list',type:'blob',size:18}];
    else throw Error('Unexpected API request '+url.pathname);
    return new Response(JSON.stringify({truncated:false,tree}),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try{
    const result=await listRepository('meta');
    assert.equal(result.folder,'geo/geosite');
    assert.equal(result.files[0].ext,'mrs');
    assert.ok(result.files[0].url.includes('geo/geosite/google.mrs'));
    assert.ok(seen.every(url=>url.includes('/git/trees/')));
  }finally{globalThis.fetch=original;}
});

test('HTTPS reverse-proxy same-host Origin is allowed while cross-origin and cross-site remain rejected',async()=>{
  const app=createServer({sqlitePath:':memory:'}),url=await listen(app);
  const host=new URL(url).host;
  try{
    const httpsSameHost=await post(url+'/api/parse-nodes',{client:'clash',text:'proxies:\n  - {name: One, type: ss, server: 198.51.100.1, port: 443, cipher: aes-128-gcm, password: pw}'},{Origin:'https://'+host});
    assert.equal(httpsSameHost.status,200);
    assert.equal((await httpsSameHost.json()).nodes.length,1);

    const foreignOrigin=await post(url+'/api/parse-nodes',{client:'clash',text:'proxies: []'},{Origin:'https://evil.example'});
    assert.equal(foreignOrigin.status,403);

    const crossSite=await post(url+'/api/parse-nodes',{client:'clash',text:'proxies: []'},{'Sec-Fetch-Site':'cross-site'});
    assert.equal(crossSite.status,403);
  }finally{await close(app);}
});

test('server publish allows custom ruleset URLs while blocking traversal, credentials, non-HTTP(S), malformed URLs, and publicMode private/HTTP URLs',async()=>{
  const app=createServer({sqlitePath:':memory:'}),url=await listen(app);
  const pubApp=createServer({sqlitePath:':memory:',publicMode:true,publicUrl:'https://subgraft.example',policy:{publicMode:true},key:Buffer.alloc(32,7).toString('base64')}),pubUrl=await listen(pubApp);
  try{
    for(const [client,src,extra] of [
      ['clash',{tag:'custom_clash',name:'custom_clash',path:'rules.yaml',ext:'yaml',url:'https://custom.example/rules.yaml?v=2'},{}],
      ['quantumultx',{tag:'custom_qx',name:'custom_qx',path:'rule.list',ext:'list',url:'https://ddgksf2013.top/rule.list?v=1'},{}],
      ['loon',{tag:'custom_loon',name:'custom_loon',path:'rule.list',ext:'list',url:'https://custom.example/rules/my.list'},{}],
      ['singbox',{tag:'custom_sb',name:'custom_sb',path:'outside.srs',ext:'srs',url:'https://example.com/outside.srs'},{sources:[{id:'s1',name:'Sub',url:'https://nodes.example/sub'}]}],
    ]){
      const config=createPreset(client,'simple');
      config.rules.push({...newRule(),type:'ruleset',name:'custom',policy:config.final,sources:[src]});
      const response=await post(url+'/api/publish',{client,config,...extra});
      assert.equal(response.status,201,src.tag);
    }
    const badCases=[
      ['quantumultx',{tag:'trav',name:'trav',path:'trav.list',ext:'list',iosNative:true,url:'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/%2e%2e/%2e%2e/attacker/repo/main/evil.list'},/非法路径片段/],
      ['quantumultx',{tag:'trav2',name:'trav2',path:'trav2.list',ext:'list',url:'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/..%2f..%2fattacker/repo/main/evil.list'},/非法路径片段/],
      ['loon',{tag:'creds',name:'creds',path:'creds.list',ext:'list',url:'https://user:pass@custom.example/rule.list'},/用户名或密码/],
      ['quantumultx',{tag:'ftp',name:'ftp',path:'ftp.list',ext:'list',url:'ftp://custom.example/rule.list'},/HTTP 或 HTTPS/],
      ['quantumultx',{tag:'badurl',name:'badurl',path:'badurl.list',ext:'list',url:'not-a-valid-url'},/地址无效/],
    ];
    for(const [client,src,pattern] of badCases){
      const config=createPreset(client,'simple');
      config.rules.push({...newRule(),type:'ruleset',name:'bad',policy:config.final,sources:[src]});
      const response=await post(url+'/api/publish',{client,config});
      const data=await response.json();
      assert.equal(response.status,400,src.tag);
      assert.match(data.error,pattern,src.tag);
    }
    for(const [client,src,pattern] of [
      ['clash',{tag:'pub_http',name:'pub_http',path:'r.yaml',ext:'yaml',url:'http://custom.example/r.yaml'},/HTTPS/],
      ['clash',{tag:'pub_port',name:'pub_port',path:'r.yaml',ext:'yaml',url:'https://custom.example:8443/r.yaml'},/443/],
      ['singbox',{tag:'pub_priv',name:'pub_priv',path:'r.srs',ext:'srs',url:'https://127.0.0.1/r.srs'},/受限或内网/],
    ]){
      const config=createPreset(client,'simple');
      config.rules.push({...newRule(),type:'ruleset',name:'pubbad',policy:config.final,sources:[src]});
      const response=await post(pubUrl+'/api/publish',{client,config});
      const data=await response.json();
      assert.equal(response.status,400,src.tag);
      assert.match(data.error,pattern,src.tag);
    }
  }finally{await close(app);await close(pubApp);}
});

test('repository browser normalizes trailing slashes and rejects unsafe folder paths',async()=>{
  const {listRepository}=await import('../src/server/repositories.mjs');
  const original=globalThis.fetch;
  globalThis.fetch=async input=>{
    const u=new URL(input);let tree;
    if(u.pathname.endsWith('/git/trees/sing'))tree=[{path:'ACL4SSR',type:'tree',sha:'acl'}];
    else if(u.pathname.endsWith('/git/trees/acl'))tree=[{path:'sample.srs',type:'blob',size:10}];
    else throw Error('Unexpected API request '+u.pathname);
    return new Response(JSON.stringify({truncated:false,tree}),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try{
    const result=await listRepository('karing','ACL4SSR/');
    assert.equal(result.folder,'ACL4SSR');
    assert.equal(result.files[0].path,'ACL4SSR/sample.srs');
    assert.ok(!result.files[0].url.includes('ACL4SSR//'));
    for(const bad of ['/ACL4SSR','ACL4SSR/../etc','ACL4SSR//sub','ACL4SSR\\sub']){
      await assert.rejects(()=>listRepository('karing',bad),/目录不在指定仓库范围内/);
    }
  }finally{globalThis.fetch=original;}
});

test('prototype keys are rejected as unknown clients across all endpoints and parsers',async()=>{
  const app=createServer({sqlitePath:':memory:'}),url=await listen(app);
  try{
    for(const client of ['toString','constructor','valueOf','__proto__']){
      for(const [route,payload] of [
        ['/api/parse-nodes',{client,text:'ss://YWVzLTEyOC1nY206cGFzcw@proxy.example:443#One'}],
        ['/api/source',{client,sources:[]}],
        ['/api/publish',{client,config:{groups:[],rules:[]}}],
      ]){
        const res=await post(url+route,payload);
        assert.equal(res.status,400,client+' '+route);
        assert.match((await res.json()).error,/未知客户端|缺少有效的客户端配置/);
      }
      assert.throws(()=>compile({groups:[],rules:[]},client),/未知客户端/);
      assert.throws(()=>compileSection({groups:[],rules:[]},client,'dns'),/未知客户端/);
      assert.throws(()=>validateEditor({client,scope:'preview',text:'{}'}),/未知客户端/);
      await assert.rejects(()=>parseUpstream('ss://YWVzLTEyOC1nY206cGFzcw@proxy.example:443#One',client),/未知客户端/);
      await assert.rejects(()=>compilePublished({client,sources:[],config:{groups:[],rules:[]}},{},()=>{},()=>{}),/未知客户端/);
    }
    for(const badBody of ['null','[]','"str"','{invalid']){
      const res=await fetch(url+'/api/parse-nodes',{method:'POST',headers:{'Content-Type':'application/json'},body:badBody});
      assert.equal(res.status,400,badBody);
    }
  }finally{await close(app);}
});

test('all high-cost endpoints invoke rate-limit protection while health remains exempt',async()=>{
  let charges=0;
  let block=false;
  const protection={
    async chargeApi(){
      charges++;
      if(block)throw serviceError(429,'请求过于频繁，请稍后重试');
    },
  };
  const app=createServer({sqlitePath:':memory:',protection}),url=await listen(app);
  const config=createPreset('clash','simple');
  try{
    const healthBefore=await fetch(url+'/api/health');
    assert.equal(healthBefore.status,200);
    assert.equal(charges,0);

    block=true;
    const healthBlocked=await fetch(url+'/api/health');
    assert.equal(healthBlocked.status,200);

    const endpoints=[
      ['GET','/api/rules?repo=meta'],
      ['POST','/api/parse-nodes',{client:'clash',text:'proxies: []'}],
      ['POST','/api/source',{client:'clash',sources:[]}],
      ['POST','/api/storage/test',{storage:{mode:'default'}}],
      ['POST','/api/publish',{client:'clash',config}],
      ['POST','/api/publish',{invalid:true},{'X-SubGraft-Management':'a'.repeat(32)}],
      ['POST','/api/publish/status',{},{'X-SubGraft-Management':'a'.repeat(32)}],
      ['GET','/s/'+'a'.repeat(32)],
    ];
    for(const [method,route,payload,extraHeaders={}] of endpoints){
      const before=charges;
      const res=method==='GET'
        ?await fetch(url+route,{headers:extraHeaders})
        :await post(url+route,payload,extraHeaders);
      assert.equal(res.status,429,method+' '+route);
      assert.equal(res.headers.get('retry-after'),'60',method+' '+route);
      assert.equal(charges,before+1,method+' '+route+' charged');
    }
  }finally{await close(app);}
});

test('static serving sets strict CSP allowing inline style attributes while blocking inline style/script elements',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'subgraft-static-'));
  await writeFile(path.join(dir,'index.html'),'<!doctype html><div style="transform:none">ok</div>');
  await mkdir(path.join(dir,'assets'));
  await writeFile(path.join(dir,'assets','app.js'),'console.log(1);');
  const app=createServer({sqlitePath:':memory:',staticDir:dir}),url=await listen(app);
  try{
    const res=await fetch(url+'/');
    assert.equal(res.status,200);
    assert.equal(res.headers.get('x-content-type-options'),'nosniff');
    assert.equal(res.headers.get('referrer-policy'),'no-referrer');
    const csp=res.headers.get('content-security-policy')||'';
    const directives=Object.fromEntries(csp.split(';').map(part=>part.trim()).filter(Boolean).map(part=>{
      const [name,...rest]=part.split(/\s+/);
      return [name,rest.join(' ')];
    }));
    assert.equal(directives['default-src'],"'self'");
    assert.equal(directives['style-src'],"'self'");
    assert.equal(directives['style-src-attr'],"'unsafe-inline'");
    assert.ok(!directives['script-src'].includes("'unsafe-inline'"));
    assert.ok(!directives['script-src'].includes("'unsafe-eval'"));
    assert.equal(directives['object-src'],"'none'");
    assert.equal(directives['base-uri'],"'none'");
    assert.equal(directives['frame-ancestors'],"'none'");

    const asset=await fetch(url+'/assets/app.js');
    assert.equal(asset.status,200);
    assert.match(asset.headers.get('cache-control')||'',/immutable/);

    assert.equal((await fetch(url+'/assets/..%2f..%2fpackage.json')).status,403);
    assert.equal((await fetch(url+'/%E0%A4%A')).status,400);
    assert.equal((await fetch(url+'/assets')).status,404);
    assert.equal((await fetch(url+'/missing.txt')).status,404);
  }finally{
    await close(app);
    await rm(dir,{recursive:true,force:true});
  }
});

test('local shared section-sync and compileSection round-trip full preview and individual sections cleanly', async () => {
  const mh = createPreset('clash', 'routing');
  const sources = [{ id: 's1', name: '机场A', url: 'https://example.com/sub' }];
  const compiled = compile(mh, 'clash', { mode: 'full', remoteSubscriptions: sources });
  assert.deepEqual(compiled.errors, []);
  const edited = compiled.text
    .replace('log-level: info', 'log-level: debug')
    .replace('MATCH,🟣 Default', 'MATCH,DIRECT');
  const synced = syncSectionToConfig('clash', 'preview', edited, mh, sources, {
    baselineText: compiled.text,
    mode: 'full',
  });
  assert.deepEqual(synced.errors, []);
  assert.equal(synced.exactMatch, true);
  assert.equal(synced.config.logLevel, 'debug');
  assert.equal(synced.config.final, 'DIRECT');

  const sb = createPreset('singbox', 'routing');
  const sbDns = compileSection(sb, 'singbox', 'dns');
  const sbObj = JSON.parse(sbDns.text);
  sbObj.dns.disable_cache = true;
  sbObj.dns.optimistic = true;
  const sbSynced = syncSectionToConfig('singbox', 'dns', JSON.stringify(sbObj, null, 2), sb);
  assert.deepEqual(sbSynced.errors, []);
  assert.equal(sbSynced.config.dns.cache, false);
  assert.equal(sbSynced.config.dns.optimistic, true);
});

test("vercel.mjs defines static string literal header values for Vercel CI/CD validation", async () => {
  const { readFile } = await import("node:fs/promises");
  const [{ config }, source] = await Promise.all([
    import("../vercel.mjs"),
    readFile(new URL("../vercel.mjs", import.meta.url), "utf8"),
  ]);
  assert.ok(Array.isArray(config.headers) && config.headers.length > 0);
  for (const rule of config.headers) {
    assert.equal(typeof rule.source, "string");
    for (const h of rule.headers) {
      assert.equal(typeof h.key, "string");
      assert.equal(typeof h.value, "string");
      assert.ok(h.value.length > 0);
    }
  }
  const cspHeader = config.headers[0].headers.find((h) => h.key === "Content-Security-Policy");
  assert.ok(cspHeader);
  assert.match(cspHeader.value, /style-src 'self'/);
  assert.match(cspHeader.value, /style-src-attr 'unsafe-inline'/);
  assert.match(cspHeader.value, /object-src 'none'/);
  // Ensure header values in vercel.mjs are literal strings, not variable references
  assert.match(source, /"key":\s*"Content-Security-Policy",[\s\S]*?"value":\s*"default-src /);
});

test('handler rejects protocol-relative req.url, userinfo Host headers, and untrusted X-Forwarded-Proto', async () => {
  const { createHandler } = await import('../src/server/handler.mjs');
  const { publicationOptions } = await import('../src/server/publications.mjs');
  const { openDatabase } = await import('../src/server/storage/database.mjs');
  const handler = createHandler({
    ...publicationOptions({}),
    sqlitePath: ':memory:',
    openDatabase,
  });
  const trustedProxyHandler = createHandler({
    ...publicationOptions({ SUBGRAFT_TRUST_PROXY: '1' }),
    sqlitePath: ':memory:',
    openDatabase,
  });
  const invoke = async (target, { url, method = 'GET', headers = {}, encrypted = false }) => {
    let status = 0;
    const outHeaders = {};
    let bodyText = '';
    const res = {
      setHeader(k, v) { outHeaders[k.toLowerCase()] = v; },
      writeHead(code, map = {}) {
        status = code;
        for (const [k, v] of Object.entries(map)) outHeaders[k.toLowerCase()] = v;
      },
      end(chunk) {
        if (chunk !== undefined) bodyText += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      },
    };
    await target({
      url,
      method,
      headers: { host: 'subgraft.example', ...headers },
      socket: { encrypted, remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() {},
    }, res);
    return { status, headers: outHeaders, json: () => JSON.parse(bodyText) };
  };
  try {
    for (const badUrl of ['//evil.example/api/health', 'http://evil.example/api/health', '/\\evil.example/api/health']) {
      const res = await invoke(handler, { url: badUrl });
      assert.equal(res.status, 400, badUrl);
      assert.match(res.json().error, /请求地址无效/);
    }

    for (const badHost of ['user:pass@subgraft.example', 'user@subgraft.example', '@subgraft.example', 'subgraft.example evil']) {
      const res = await invoke(handler, { url: '/api/health', headers: { host: badHost } });
      assert.equal(res.status, 400, badHost);
      assert.match(res.json().error, /请求地址无效/);
    }

    // Without SUBGRAFT_TRUST_PROXY=1, X-Forwarded-Proto must be ignored
    const spoofed = await invoke(handler, {
      url: '/api/health',
      headers: { 'x-forwarded-proto': 'https', origin: 'http://subgraft.example' },
    });
    assert.equal(spoofed.status, 200);
    assert.equal(spoofed.json().publicUrl, 'http://subgraft.example');

    // Direct TLS (socket.encrypted=true) still enforces HTTPS same-host Origin
    const tlsHttpOrigin = await invoke(handler, {
      url: '/api/health',
      encrypted: true,
      headers: { origin: 'http://subgraft.example' },
    });
    assert.equal(tlsHttpOrigin.status, 403);

    const tlsSameOrigin = await invoke(handler, {
      url: '/api/health',
      encrypted: true,
      headers: { origin: 'https://subgraft.example' },
    });
    assert.equal(tlsSameOrigin.status, 200);
    assert.equal(tlsSameOrigin.json().publicUrl, 'https://subgraft.example');

    // With SUBGRAFT_TRUST_PROXY=1, X-Forwarded-Proto=https is honored and tightens HTTPS same-host Origin
    const httpsHttpOrigin = await invoke(trustedProxyHandler, {
      url: '/api/health',
      headers: { 'x-forwarded-proto': 'https', origin: 'http://subgraft.example' },
    });
    assert.equal(httpsHttpOrigin.status, 403);

    const httpsSameOrigin = await invoke(trustedProxyHandler, {
      url: '/api/health',
      headers: { 'x-forwarded-proto': 'https', origin: 'https://subgraft.example' },
    });
    assert.equal(httpsSameOrigin.status, 200);
    assert.equal(httpsSameOrigin.json().publicUrl, 'https://subgraft.example');
  } finally {
    await handler.close();
    await trustedProxyHandler.close();
  }
});

test('vercel.mjs covers / and /index.html with strict CSP and /(.*) with nosniff and referrer-policy', async () => {
  const { readFile } = await import('node:fs/promises');
  const [{ config }, source] = await Promise.all([
    import('../vercel.mjs'),
    readFile(new URL('../vercel.mjs', import.meta.url), 'utf8'),
  ]);
  const bySource = new Map(config.headers.map((rule) => [rule.source, new Map(rule.headers.map((h) => [h.key, h.value]))]));
  for (const route of ['/', '/index.html']) {
    const hdrs = bySource.get(route);
    assert.ok(hdrs, 'missing rule for ' + route);
    assert.match(hdrs.get('Content-Security-Policy') || '', /frame-ancestors 'none'/);
    assert.equal(hdrs.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(hdrs.get('Referrer-Policy'), 'no-referrer');
  }
  const catchAll = bySource.get('/(.*)');
  assert.ok(catchAll, 'missing catch-all /(.*)');
  assert.equal(catchAll.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(catchAll.get('Referrer-Policy'), 'no-referrer');
  assert.doesNotMatch(source, /"value":\s+[^"\s]/);
  assert.doesNotMatch(source, /"headers":\s+[^[\s]/);
  // Vercel CI/CD parses the headers block statically: it must be pure inline JSON literals (no identifier refs)
  const headersMatch = source.match(/"headers":\s*(\[[\s\S]*\])\s*\n\};/);
  assert.ok(headersMatch, 'vercel.mjs must end with a static literal headers array');
  assert.deepEqual(JSON.parse(headersMatch[1]), config.headers);
});

test('static server compresses compressible files with br/gzip and serves ETag/304 and Cache-Control headers', async () => {
  const http = await import('node:http');
  const zlib = await import('node:zlib');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'subgraft-cache-'));
  const html = '<!doctype html><main>' + 'SubGraft '.repeat(200) + '</main>';
  const preset = JSON.stringify({ templateId: 'simple', data: 'x'.repeat(1500) });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg">' + '<path d="M0 0h10v10z"/>'.repeat(50) + '</svg>';
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  await writeFile(path.join(dir, 'index.html'), html);
  await mkdir(path.join(dir, 'presets'));
  await writeFile(path.join(dir, 'presets', 'clash-simple.json'), preset);
  await mkdir(path.join(dir, 'client-icons'));
  await writeFile(path.join(dir, 'client-icons', 'clash.svg'), svg);
  await writeFile(path.join(dir, 'client-icons', 'clash.png'), png);
  const app = createServer({ sqlitePath: ':memory:', staticDir: dir });
  const baseUrl = await listen(app);
  const rawGet = (pathname, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request(baseUrl + pathname, { method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  try {
    const idxBr = await rawGet('/index.html', { 'Accept-Encoding': 'gzip, br' });
    assert.equal(idxBr.status, 200);
    assert.equal(idxBr.headers['cache-control'], 'no-cache');
    assert.equal(idxBr.headers['content-encoding'], 'br');
    assert.equal(idxBr.headers['vary'], 'Accept-Encoding');
    assert.ok(idxBr.headers['etag']);
    assert.equal(zlib.brotliDecompressSync(idxBr.body).toString('utf8'), html);

    const idx304 = await rawGet('/index.html', { 'If-None-Match': idxBr.headers['etag'] });
    assert.equal(idx304.status, 304);
    assert.equal(idx304.body.length, 0);

    const presetGz = await rawGet('/presets/clash-simple.json', { 'Accept-Encoding': 'gzip' });
    assert.equal(presetGz.status, 200);
    assert.equal(presetGz.headers['cache-control'], 'public, max-age=86400');
    assert.equal(presetGz.headers['content-encoding'], 'gzip');
    assert.equal(presetGz.headers['vary'], 'Accept-Encoding');
    assert.ok(presetGz.headers['etag']);
    assert.equal(zlib.gunzipSync(presetGz.body).toString('utf8'), preset);

    const preset304 = await rawGet('/presets/clash-simple.json', { 'If-None-Match': presetGz.headers['etag'] });
    assert.equal(preset304.status, 304);

    const iconSvg = await rawGet('/client-icons/clash.svg', { 'Accept-Encoding': 'br' });
    assert.equal(iconSvg.status, 200);
    assert.equal(iconSvg.headers['cache-control'], 'public, max-age=86400');
    assert.equal(iconSvg.headers['content-encoding'], 'br');
    assert.equal(zlib.brotliDecompressSync(iconSvg.body).toString('utf8'), svg);

    const iconPng = await rawGet('/client-icons/clash.png', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(iconPng.status, 200);
    assert.equal(iconPng.headers['cache-control'], 'public, max-age=86400');
    assert.equal(iconPng.headers['content-encoding'], undefined);
    assert.deepEqual(iconPng.body, png);
  } finally {
    await close(app);
    await rm(dir, { recursive: true, force: true });
  }
});

test('/api/rules sets Cache-Control and forwards GITHUB_TOKEN, and /s/<token> stays uncompressed even over 1 KB', async () => {
  const http = await import('node:http');
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.GITHUB_TOKEN;
  const seenAuth = [];
  process.env.GITHUB_TOKEN = 'ghp_test_token_123';
  const app = createServer({ sqlitePath: ':memory:' });
  const baseUrl = await listen(app);
  const rawGet = (pathname, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request(baseUrl + pathname, { method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  try {
    globalThis.fetch = async (input, init) => {
      const target = new URL(input);
      if (target.hostname === 'api.github.com') {
        seenAuth.push(init?.headers?.Authorization);
        if (target.pathname.endsWith('/git/trees/master')) {
          return new Response(JSON.stringify({ truncated: false, tree: [{ path: 'Clash', type: 'tree', sha: 'clash-sha' }] }), { status: 200 });
        }
        if (target.pathname.endsWith('/git/trees/clash-sha')) {
          return new Response(JSON.stringify({ truncated: false, tree: [{ path: 'Ruleset', type: 'tree', sha: 'rs-sha' }] }), { status: 200 });
        }
        if (target.pathname.endsWith('/git/trees/rs-sha')) {
          return new Response(JSON.stringify({ truncated: false, tree: [{ path: 'Demo.list', type: 'blob', size: 10 }] }), { status: 200 });
        }
      }
      return originalFetch(input, init);
    };
    const rulesRes = await originalFetch(baseUrl + '/api/rules?repo=acl');
    assert.equal(rulesRes.status, 200);
    assert.equal(rulesRes.headers.get('cache-control'), 'public, max-age=300, stale-while-revalidate=600');
    assert.ok(seenAuth.length > 0 && seenAuth.every((h) => h === 'Bearer ghp_test_token_123'));

    // Publish a Clash routing config (> 1 KB) and verify /s/<token> never applies app-level compression
    const config = createPreset('clash', 'routing');
    const pubRes = await originalFetch(baseUrl + '/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'clash', config }),
    });
    assert.equal(pubRes.status, 201);
    const { readToken } = await pubRes.json();

    const plain = await rawGet('/s/' + readToken, { 'Accept-Encoding': 'identity' });
    assert.equal(plain.status, 200);
    assert.ok(plain.body.length > 1024);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.headers['vary'], undefined);

    const br = await rawGet('/s/' + readToken, { 'Accept-Encoding': 'br, gzip' });
    assert.equal(br.status, 200);
    assert.equal(br.headers['content-encoding'], undefined);
    assert.equal(br.headers['vary'], undefined);
    assert.notEqual(br.body[0], 0x1b);
    assert.equal(br.body.toString('utf8'), plain.body.toString('utf8'));

    const gz = await rawGet('/s/' + readToken, { 'Accept-Encoding': 'gzip' });
    assert.equal(gz.status, 200);
    assert.equal(gz.headers['content-encoding'], undefined);
    assert.equal(gz.headers['vary'], undefined);
    assert.equal(gz.body.toString('utf8'), plain.body.toString('utf8'));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = originalToken;
    await close(app);
  }
});

test('/api/parse-nodes compact mode omits top-level duplicates and parseUpstreamAll reuses ClashMeta output for xray', async () => {
  const { parseUpstreamAll } = await import('../src/server/subscriptions.mjs');
  const ssUri = 'ss://YWVzLTEyOC1nY206cGFzcw@198.51.100.10:443#ReuseNode';

  // Instrument Sub-Store produce() to count ClashMeta invocations
  const produceTargets = [];
  const realRes = await parseUpstreamAll(ssUri, 'clash');
  assert.equal(realRes.conversions.clash.nodes.length, 1);
  assert.equal(realRes.conversions.xray.nodes.length, 1);

  const customRes = await parseUpstreamAll(
    ssUri,
    'clash',
    async () => ({
      parse: () => [{ name: 'ReuseNode', type: 'ss', server: '198.51.100.10', port: 443, cipher: 'aes-128-gcm', password: 'pass' }],
      produce: (items, target) => {
        produceTargets.push(target);
        if (target === 'ClashMeta') return 'proxies:\n  - {name: ReuseNode, type: ss, server: 198.51.100.10, port: 443, cipher: aes-128-gcm, password: pass}\n';
        if (target === 'sing-box') return JSON.stringify({ outbounds: [{ tag: 'ReuseNode', type: 'shadowsocks', server: '198.51.100.10', server_port: 443, method: 'aes-128-gcm', password: 'pass' }] });
        if (target === 'QX') return 'shadowsocks=198.51.100.10:443, method=aes-128-gcm, password=pass, tag=ReuseNode';
        return 'ReuseNode = shadowsocks, 198.51.100.10, 443, aes-128-gcm, pass';
      },
    }),
  );
  assert.equal(produceTargets.filter((t) => t === 'ClashMeta').length, 1);
  assert.equal(customRes.conversions.xray.nodes.length, 1);
  assert.equal(customRes.conversions.xray.nodes[0].tag, 'ReuseNode');

  const app = createServer({ sqlitePath: ':memory:' });
  const url = await listen(app);
  try {
    const compactRes = await post(url + '/api/parse-nodes', {
      client: 'clash',
      text: ssUri,
      allClients: true,
      compact: true,
    });
    assert.equal(compactRes.status, 200);
    const body = await compactRes.json();
    assert.equal('nodes' in body, false);
    assert.equal('warnings' in body, false);
    assert.equal(body.importedCount, 1);
    assert.equal(body.conversions.clash.nodes.length, 1);
    assert.equal(body.conversions.xray.nodes.length, 1);
  } finally {
    await close(app);
  }
});

test('Vercel api/subgraft.mjs returns 400 JSON instead of throwing 500 on malformed or protocol-relative URLs', async () => {
  const { default: subgraft } = await import('../api/subgraft.mjs');
  const invoke = async (rawUrl) => {
    let status = 0;
    let bodyText = '';
    const res = {
      setHeader() {},
      writeHead(code) { status = code; },
      end(chunk) {
        if (chunk !== undefined) bodyText += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      },
    };
    await subgraft({
      url: rawUrl,
      method: 'GET',
      headers: { host: 'subgraft.example' },
      socket: { encrypted: true, remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() {},
    }, res);
    return { status, json: () => JSON.parse(bodyText) };
  };

  for (const badUrl of ['http://[', '//evil.example/api/subgraft?__subgraft_path=health', '/\\evil/api/health']) {
    const res = await invoke(badUrl);
    assert.equal(res.status, 400, badUrl);
    assert.match(res.json().error, /请求地址无效/);
  }

  const ok = await invoke('/api/subgraft?__subgraft_path=health');
  assert.equal(ok.status, 200);
  assert.equal(ok.json().ok, true);
});

test('GET /api/rules sends Vary: Origin for explicit allowedOrigins without Origin header and ACAO * for wildcard', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const target = new URL(input);
    if (target.hostname === 'api.github.com') {
      if (target.pathname.endsWith('/git/trees/master')) {
        return new Response(JSON.stringify({ truncated: false, tree: [{ path: 'Clash', type: 'tree', sha: 'c-sha' }] }), { status: 200 });
      }
      if (target.pathname.endsWith('/git/trees/c-sha')) {
        return new Response(JSON.stringify({ truncated: false, tree: [{ path: 'Ruleset', type: 'tree', sha: 'r-sha' }] }), { status: 200 });
      }
      if (target.pathname.endsWith('/git/trees/r-sha')) {
        return new Response(JSON.stringify({ truncated: false, tree: [{ path: 'VaryDemo.list', type: 'blob', size: 10 }] }), { status: 200 });
      }
    }
    return originalFetch(input, init);
  };
  const explicitApp = createServer({ sqlitePath: ':memory:', allowedOrigins: ['https://frontend.example'] });
  const wildcardApp = createServer({ sqlitePath: ':memory:', allowedOrigins: ['*'] });
  const [explicitUrl, wildcardUrl] = await Promise.all([listen(explicitApp), listen(wildcardApp)]);
  try {
    const noOrigin = await originalFetch(explicitUrl + '/api/rules?repo=acl');
    assert.equal(noOrigin.status, 200);
    assert.equal(noOrigin.headers.get('vary'), 'Origin');
    assert.equal(noOrigin.headers.get('access-control-allow-origin'), null);

    const withOrigin = await originalFetch(explicitUrl + '/api/rules?repo=acl', {
      headers: { Origin: 'https://frontend.example' },
    });
    assert.equal(withOrigin.status, 200);
    assert.equal(withOrigin.headers.get('vary'), 'Origin');
    assert.equal(withOrigin.headers.get('access-control-allow-origin'), 'https://frontend.example');

    const wildNoOrigin = await originalFetch(wildcardUrl + '/api/rules?repo=acl');
    assert.equal(wildNoOrigin.status, 200);
    assert.equal(wildNoOrigin.headers.get('access-control-allow-origin'), '*');
    assert.equal(wildNoOrigin.headers.get('vary'), null);
  } finally {
    globalThis.fetch = originalFetch;
    await close(explicitApp, wildcardApp);
  }
});

test('extractClashProxiesYaml and fast Clash flow parsing match full YAML semantics across rules, quoted symbols, anchors, and Reality short-id', async () => {
  const { extractClashProxiesYaml, parseUpstream, parseUpstreamAll } = await import('../src/server/subscriptions.mjs');

  const fullClash = [
    'port: 7890',
    'proxies:',
    '  - { name: "🇭🇰 香港 01 *2", type: trojan, server: hk1.example.com, port: 443, password: "a&b#1", sni: hk1.example.com, network: ws, ws-opts: { path: "/ws?ed=2048", headers: { Host: hk1.example.com } }, alpn: [h2, http/1.1], udp: true, skip-cert-verify: false }',
    '  - { name: "🇯🇵 日本 02", type: vmess, server: jp2.example.com, port: 443, uuid: 11111111-1111-1111-1111-111111111111, alterId: 0, cipher: auto, tls: true, udp: true }',
    'proxy-groups:',
    '  - name: Proxy',
    '    type: select',
    '    proxies: ["🇭🇰 香港 01 *2", "🇯🇵 日本 02"]',
    'rules:',
    ...Array.from({ length: 500 }, (_, i) => `  - DOMAIN-SUFFIX,site${i}.example.com,Proxy`),
    '  - MATCH,Proxy',
  ].join('\n');

  const slice = extractClashProxiesYaml(fullClash);
  assert.ok(slice && !slice.includes('rules:') && !slice.includes('proxy-groups:'));
  const single = await parseUpstream(fullClash, 'clash');
  assert.equal(single.nodes.length, 2);
  assert.equal(single.nodes[0].name, '🇭🇰 香港 01 *2');
  assert.equal(single.nodes[0].password, 'a&b#1');
  assert.deepEqual(single.nodes[0].alpn, ['h2', 'http/1.1']);
  assert.equal(single.nodes[0]['ws-opts'].headers.Host, 'hk1.example.com');

  const all = await parseUpstreamAll(fullClash, 'clash');
  assert.equal(all.conversions.clash.nodes.length, 2);
  assert.equal(all.conversions.singbox.nodes.length, 2);
  assert.equal(all.conversions.loon.nodes.length, 2);
  assert.equal(all.conversions.quantumultx.nodes.length, 2);
  assert.equal(all.conversions.shadowrocket.nodes.length, 2);
  assert.equal(all.conversions.xray.nodes.length, 2);

  // YAML anchor/alias outside quotes must bypass slice and still parse cleanly
  const anchoredClash = [
    'x-base: &base',
    '  type: trojan',
    '  port: 443',
    '  password: secret',
    'proxies:',
    '  - { <<: *base, name: "Anchored HK", server: hk.example.com }',
  ].join('\n');
  assert.equal(extractClashProxiesYaml(anchoredClash), null);
  const anchored = await parseUpstream(anchoredClash, 'clash');
  assert.equal(anchored.nodes.length, 1);
  assert.equal(anchored.nodes[0].name, 'Anchored HK');
  assert.equal(anchored.nodes[0].password, 'secret');

  // Unquoted numeric-looking Reality short-id must preserve leading zeros via Sub-Store normalizer
  const realityClash = [
    'proxies:',
    '  - { name: "Reality-HK", type: vless, server: r.example.com, port: 443, uuid: 11111111-1111-1111-1111-111111111111, tls: true, servername: www.example.com, flow: xtls-rprx-vision, reality-opts: { public-key: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, short-id: 01234567 }, client-fingerprint: chrome }',
  ].join('\n');
  const realityAll = await parseUpstreamAll(realityClash, 'clash');
  assert.equal(realityAll.conversions.singbox.nodes[0].tls.reality.short_id, '01234567');
});
