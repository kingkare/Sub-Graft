import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import YAML from 'yaml';
import {createPreset} from '../src/server/presets.mjs';
import {compile,compileNodeRegex,compileSection,deepMerge,mergeNodes,parseNodes,sources,validateConfigText,validateConf,validateEditor,validateRuleSourceUrl,
  validatePublishedArtifact,
  formatDuration,formatIniRemoteProxyLine,formatNodeFile,parseIni,parseJsonc,extractConfigSection} from '../src/shared/compiler.js';
import {addArrayComment,createDisabledComments,normalizeSingboxInboundNetwork,stringifyJsonWithComments} from '../src/shared/compiler/shared.js';
import {CLIENTS,UI_CLIENTS,SUBSCRIPTION_ALL_ID,SUBSCRIPTION_MANUAL_ID,SENSITIVE_TEXT_RE,applyNodeOrder,defaultClient,defaultRoutingPreset,groupIncludedSubscriptions,hasSensitiveText,isManualNode,isSingboxClient,newProject,newRule,newSingboxInbound,publicTemplate,ruleTypeField,ruleTypeLabel,ruleTypesFor,stripNodeMeta,validateProject,stripSecrets,stripSensitiveObject,activeClientConfig,entryStateKey} from '../src/shared/model.js';
import {syncSectionToConfig} from '../src/shared/section-sync.js';
import {clashToXray} from '../src/shared/xray.js';
import {
  changeXrayNodeProtocol,
  newXrayProxyNode,
  parseEditedXrayNode,
  patchXrayNode,
  readXrayNodeFields,
  serializeXrayNode,
  xrayNodePreview,
  xrayNodeTypeBadge,
} from '../src/utils/xray-node.js';

const clients=['clash','singbox','loon','quantumultx','shadowrocket'];

test('entry switches omit disabled rules, groups, DNS entries, and native extensions from compiled output',()=>{
  const config=createPreset('singbox','routing'), rule=newRule(), group={...config.groups[0],id:'disabled-group',name:'Disabled group'},
    server={id:'disabled-server',tag:'disabled-server',type:'local'}, dnsRule={id:'disabled-dns-rule',type:'domain',values:'disabled.example',server:config.dns.final,action:'reject'},
    extension={id:'disabled-extension',name:'Disabled extension',values:'{"route":{"auto_detect_interface":false}}'};
  rule.name='Disabled route';rule.values='disabled-route.example';rule.policy='DIRECT';
  config.rules.push(rule);config.groups.push(group);config.dns.servers.push(server);config.dns.rules.push(dnsRule);config.nativeExtensionEntries.rules.push(extension);
  config.mitm={hostname:'disabled.example\nretained.example'};
  config.dns.nameservers='disabled.example\nretained.example';
  Object.assign(config.entryEnabled,{
    [entryStateKey('rules',rule)]:false,[entryStateKey('groups',group)]:false,
    [entryStateKey('dns.servers',server)]:false,[entryStateKey('dns.rules',dnsRule)]:false,
    [entryStateKey('extensions:rules',extension)]:false,[entryStateKey('mitm.hostnames','disabled.example',0)]:false,
    [entryStateKey('dns.textServers:dns.nameservers','disabled.example',0)]:false,
  });
  const active=activeClientConfig(config), result=compile(config,'singbox',{mode:'template'});
  assert.deepEqual(result.errors,[]);
  assert.ok(!active.rules.some(item=>item.id===rule.id));
  assert.ok(!active.groups.some(item=>item.id===group.id));
  assert.ok(!active.dns.servers.some(item=>item.id===server.id));
  assert.ok(!active.dns.rules.some(item=>item.id===dnsRule.id));
  assert.ok(!active.nativeExtensionEntries.rules.some(item=>item.id===extension.id));
  assert.ok(!active.mitm.hostname.includes('disabled.example'));
  assert.equal(active.dns.nameservers,'retained.example');
  assert.ok(!JSON.stringify(result.config).includes('disabled-route.example'));
  assert.ok(!result.config.outbounds.some(item=>item.tag==='Disabled group'));
  assert.ok(!result.config.dns.servers.some(item=>item.tag==='disabled-server'));
  assert.ok(!result.config.dns.rules.some(item=>item.domain?.includes('disabled.example')));
  assert.equal(result.config.route.auto_detect_interface,true);
  assert.ok(config.rules.some(item=>item.id===rule.id));
});

test('MITM native extension switches comment out disabled rewrite and script entries',()=>{
  const config=createPreset('loon','routing');
  const rewriteEntry={id:'mw-1',name:'Rewrite',values:'[Rewrite]\n^https://example.com/old url 302 https://example.com/new'};
  const scriptEntry={id:'ms-1',name:'Script',values:'[Script]\nhttp-request ^https://example.com/ script-path=example.js'};
  config.mitm.hostname='*.example.com';
  config.nativeExtensionEntries.mitm=[rewriteEntry,scriptEntry];
  config.entryEnabled={
    [entryStateKey('extensions:mitm',rewriteEntry)]:false,
    [entryStateKey('extensions:mitm',scriptEntry)]:false,
  };
  const active=activeClientConfig(config), result=compile(config,'loon',{mode:'template'});
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(active.nativeExtensionEntries.mitm,[]);
  assert.deepEqual(parseIni(result.text).Rewrite,[]);
  assert.deepEqual(parseIni(result.text).Script,[]);
  assert.match(result.text,/#\s*\^https:\/\/example\.com\/old/);
  assert.match(result.text,/#\s*http-request \^https:\/\/example\.com\//);
});

test('client catalog exposes independent routing and simple templates without Surge',()=>{
  assert.deepEqual(Object.keys(UI_CLIENTS),['clash','singbox','xray','loon','quantumultx','shadowrocket']);
  assert.deepEqual(Object.keys(CLIENTS),['clash','singbox','singbox-lx','xray','loon','quantumultx','shadowrocket']);
  for(const client of [...clients,'singbox-lx'])for(const mode of ['routing','simple']){
    const config=createPreset(client,mode);
    assert.equal(config.templateId,mode);
    assert.equal(config.templateName, mode === 'routing' ? '完整分流+去广告' : '默认分流');
    if (client === 'singbox-lx') assert.ok(config.lx && typeof config.lx === 'object');
  }
});

test('section drag order persists for xray inbound entries and rejects unknown entries',()=>{
  const project=newProject();
  project.uiOrder.xray.inboundEntries=['tun','socks','other','socks'];
  const restored=validateProject(JSON.parse(JSON.stringify(project)));
  assert.deepEqual(restored.uiOrder.xray.inboundEntries,['tun','socks','http','dns']);
  assert.deepEqual(Object.keys(restored.uiOrder),['xray']);
});

test('all client templates compile with the provided default configurations',()=>{
  for(const client of clients)for(const mode of ['routing','simple']){
    const config=createPreset(client,mode);
    const result=compile(config,client,{mode:'template'});
    assert.deepEqual(result.errors,[],client+' '+mode);
    assert.ok(result.text.length>100,client+' '+mode);
  }
});

test('sing-box 1.15 preserves native route and DNS rules and does not emit tun stack',async()=>{
  const config=createPreset('singbox','routing');
  const original=JSON.parse(await readFile(new URL('../src/defaults/singbox-filter.json',import.meta.url),'utf8'));
  const result=compile(config,'singbox',{mode:'template'});
  assert.deepEqual(result.errors,[]);
  const output=JSON.parse(result.text);
  assert.equal(output.outbounds.length,original.outbounds.length);
  assert.equal(output.route.rule_set.length,original.route.rule_set.length);
  assert.ok(output.route.rules.some(rule=>rule.action==='sniff'));
  assert.ok(output.route.rules.some(rule=>rule.action==='resolve'));
  assert.equal(output.dns.rules.length,original.dns.rules.length);
  assert.ok(output.dns.servers.some(server=>server.type==='fakeip'));
  assert.ok(!('stack' in output.inbounds.find(inbound=>inbound.type==='tun')));
  assert.deepEqual(output.dns.rules[2],original.dns.rules[2]);
  assert.equal(config.nativeBase.experimental,undefined);
  assert.equal(config.inbound,undefined);
  assert.equal(config.dns.nativeObject,undefined);
  assert.equal(config.panel.secret,'');
  assert.ok(!('access_control_allow_origin' in output.experimental.clash_api));
  assert.ok(!('access_control_allow_private_network' in output.experimental.clash_api));

  const simple=compile(createPreset('singbox','simple'),'singbox',{mode:'template'}).config;
  assert.ok(simple.dns.servers.some(server=>server.type==='fakeip'));
  assert.ok(!simple.route.rule_set.some(set=>set.tag==='Anti-AD'));
});

test('sing-box panel fields use the panel editor and only emit the current token when enabled',()=>{
  const config=createPreset('singbox','routing');
  assert.ok(config.panel.listen);
  assert.ok(config.panel.ui);
  config.panel.enabled=true;
  config.panel.secret='qa-panel-token';
  const result=compile(config,'singbox',{mode:'template'});
  assert.deepEqual(result.errors,[]);
  assert.equal(JSON.parse(result.text).experimental.clash_api.secret,'qa-panel-token');
});

test('sing-box combines rule_set and scalar clash_mode in route and DNS rules', () => {
  const config = createPreset('singbox', 'routing');
  const route = config.rules.find((rule) => rule.type === 'ruleset');
  (route.nativeRule ??= {}).clash_mode = 'rule';
  const dns = config.dns.rules.find((rule) => rule.type === 'rule_set');
  (dns.nativeRule ??= {}).clash_mode = 'global';
  const compiled = compile(config, 'singbox');
  assert.deepEqual(compiled.errors, []);
  assert.ok(compiled.config.route.rules.some((rule) => rule.rule_set && rule.clash_mode === 'rule'));
  assert.ok(compiled.config.dns.rules.some((rule) => rule.rule_set && rule.clash_mode === 'global'));
  assert.ok(compiled.config.dns.rules.some((rule) => rule.clash_mode === 'direct'));
  route.nativeRule.clash_mode = '';
  assert.ok(!compile(config, 'singbox').config.route.rules.some(
    (rule) => rule.rule_set && rule.clash_mode === 'rule',
  ));
});

test('Clash conversion uses its own YAML fields and preserves default groups and rules',()=>{
  const config=createPreset('clash','routing');
  const result=compile(config,'clash',{mode:'template'});
  assert.deepEqual(result.errors,[]);
  assert.equal(result.extension,'yaml');
  assert.ok(result.config.dns['fake-ip-range']);
  assert.ok(result.config['proxy-groups'].length>=20);
  assert.ok(result.config.rules.some(rule=>rule.startsWith('RULE-SET,')));
  assert.ok(result.config.rules.some(rule=>rule==='MATCH,'+config.final));
  assert.ok(result.config.rules.includes('RULE-SET,GeoIP-Private,🟢 DIRECT,no-resolve'));
  assert.equal(result.config['rule-providers']['FakeIP-Filter'].format, 'mrs');
  assert.equal(result.config['rule-providers']['Anti-AD'].format, 'mrs');
  assert.equal(result.config['rule-providers']['Anti-AD'].proxy, config.final);
  assert.ok(!('device' in result.config.tun));
  assert.ok(!('fallback' in result.config.dns));
  assert.ok(!('external-controller-cors' in result.config));
});

test('default projects start lightweight and native presets filter regions at export', () => {
  const project = newProject();
  for (const client of ['clash', 'singbox']) {
    assert.deepEqual(compile(project.clients[client], client).errors, []);
    const simple = compile(createPreset(client, 'simple'), client).config;
    if (client === 'clash') assert.ok(!('external-controller-cors' in simple));
    else {
      assert.ok(!('access_control_allow_origin' in simple.experimental.clash_api));
      assert.ok(!('access_control_allow_private_network' in simple.experimental.clash_api));
    }
  }
  const config = createPreset('singbox', 'routing');
  config.nodes = [{ type: 'socks', tag: 'HK-01', server: '192.0.2.1', server_port: 1080 }];
  const { config: output, errors } = compile(config, 'singbox', { mode: 'full' });
  assert.deepEqual(errors, []);
  const outbounds = new Map(output.outbounds.map((outbound) => [outbound.tag, outbound]));
  assert.deepEqual(outbounds.get('🇭🇰 HK').outbounds, ['HK-01']);
  assert.ok(!outbounds.has('🇯🇵 JP'));
  assert.ok(!outbounds.has('🇺🇸 US'));
  assert.ok(output.outbounds.every((outbound) => (outbound.outbounds || []).every((tag) => outbounds.has(tag))));
  assert.equal(output.dns.servers.find(({ tag }) => tag === output.dns.final).server_port, 443);
  assert.ok(!output.route.rules.some((rule) => [rule.protocol].flat().includes('bittorrent')));
  assert.ok(!('interface_name' in output.inbounds[0]));
});

test('native JSON/YAML extension entries merge into the relevant client output',()=>{
  const clash=createPreset('clash','routing');
  clash.nativeExtensionEntries.dns=[{id:'ext-dns',name:'DNS 覆盖',values:'dns:\n  nameserver:\n    - https://9.9.9.9/dns-query\nprofile:\n  store-selected: true'}];
  const yaml=compile(clash,'clash',{mode:'template'});
  assert.deepEqual(yaml.errors,[]);
  assert.deepEqual(yaml.config.dns.nameserver,['https://9.9.9.9/dns-query']);
  assert.equal(yaml.config.profile['store-selected'],true);

  const singbox=createPreset('singbox','routing');
  singbox.nativeExtensionEntries.dns=[{id:'ext-sb',name:'DNS 缓存',values:'// comment\n{"dns":{"independent_cache":true}}'}];
  const json=compile(singbox,'singbox',{mode:'template'});
  assert.deepEqual(json.errors,[]);
  assert.equal(JSON.parse(json.text).dns.independent_cache,true);
});

test('deep merge rejects prototype-pollution keys and handles non-object bases safely',()=>{
  assert.throws(()=>deepMerge({},JSON.parse('{"constructor":{"prototype":{"polluted":true}}}')),/无效字段/);
  assert.throws(()=>deepMerge({},JSON.parse('{"__proto__":{"polluted":true}}')),/无效字段/);
  assert.throws(()=>deepMerge({},JSON.parse('{"items":[{"constructor":{"prototype":{"polluted":true}}}]}')),/无效字段/);
  assert.deepEqual(deepMerge({a:[1,2],b:'text'},{a:{nested:true},b:{ok:1}}),{a:{nested:true},b:{ok:1}});
  assert.equal(entryStateKey('rules',null,3),'rules:3');
});

test('iOS clients compile rulesets directly to native remote rule references without inlining',()=>{
  const url='https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/AI.list';
  for(const client of ['loon','quantumultx','shadowrocket']){
    const config=defaultClient(client);config.templateId='custom';
    config.rules=[
      {...newRule(),type:'ruleset',name:'AI',policy:'PROXY',sources:[{tag:'AI',name:'AI',path:'AI.list',ext:'list',url,updateInterval:86400,optParser:false}]},
      {...newRule(),enabled:false,type:'ruleset',name:'Muted',policy:'DIRECT',sources:[{tag:'Muted',name:'Muted',path:'Muted.list',ext:'list',url}]},
    ];
    const result=compile(config,client,{mode:'template'});
    assert.deepEqual(result.errors,[],client);
    assert.ok(!result.warnings.some((w)=>w.includes('展开到本地规则')),client);
    const ini=parseIni(result.text);
    if(client==='loon'){
      assert.equal(ini['Remote Rule'].length,1);
      assert.equal(ini['Remote Rule'][0],url+', policy=PROXY, tag=AI, update-interval=86400, enabled=true');
      assert.match(result.text,/# https:\/\/raw\.githubusercontent\.com\/Repcz\/Tool\/X\/Loon\/Rules\/AI\.list, policy=DIRECT, tag=Muted/);
    } else if(client==='quantumultx'){
      assert.equal(ini.filter_remote.length,1);
      assert.equal(ini.filter_remote[0],url+', tag=AI, force-policy=proxy, update-interval=86400, opt-parser=false, enabled=true');
      assert.match(result.text,/# https:\/\/raw\.githubusercontent\.com\/Repcz\/Tool\/X\/Loon\/Rules\/AI\.list, tag=Muted, force-policy=direct/);
    } else {
      assert.ok(ini.Rule.includes('RULE-SET,'+url+',PROXY'));
      assert.match(result.text,/# RULE-SET,https:\/\/raw\.githubusercontent\.com\/Repcz\/Tool\/X\/Loon\/Rules\/AI\.list,DIRECT/);
    }
  }
});

test('iOS presets round-trip general, dns, groups, rules, and mitm sections losslessly via syncIni',async()=>{
  const {buildAllPresets} = await import('../src/scripts/generate-presets.mjs');
  const generated = buildAllPresets();
  for (const [file, config] of generated) {
    const disk = await readFile(new URL('../public/presets/' + file, import.meta.url), 'utf8');
    const expected = JSON.stringify(config, (key, item) => (key === 'id' ? undefined : item), 2) + '\n';
    assert.equal(disk, expected, file + ' is out of date');
  }
  for (const client of ['loon', 'quantumultx', 'shadowrocket']) {
    for (const mode of ['simple', 'routing']) {
      const cfg = createPreset(client, mode);
      const compiled = compile(cfg, client, { mode: 'template' });
      assert.deepEqual(compiled.errors, [], client + ' ' + mode);
      for (const sec of ['general', 'dns', 'groups', 'rules', 'mitm']) {
        const ext = extractConfigSection(compiled, client, sec);
        if (!ext.text.trim()) continue;
        const synced = syncSectionToConfig(client, sec, ext.text, cfg);
        assert.deepEqual(synced.errors, [], client + ' ' + mode + ' ' + sec);
        assert.equal(synced.exactMatch, true, client + ' ' + mode + ' ' + sec + ' exactMatch');
      }
    }
  }
  // Quantumult X [mitm] emits skip_validating_cert instead of skip-server-cert-verify
  const qx = createPreset('quantumultx', 'simple');
  qx.mitm.enabled = true;
  qx.mitm.hostname = '*.example.com';
  qx.mitm.skipCertVerify = true;
  const qxOut = compile(qx, 'quantumultx', { mode: 'template' });
  assert.deepEqual(qxOut.errors, []);
  assert.ok(parseIni(qxOut.text).mitm.includes('skip_validating_cert = true'));
  assert.ok(!parseIni(qxOut.text).mitm.includes('skip-server-cert-verify = true'));
});

test('custom rules retain their position, native syntax, and disabled state for every client',()=>{
  for(const client of clients){
    const config=defaultClient(client);config.templateId='custom';
    const json=client==='singbox';
    const first={...newRule(),type:'domain',values:'before.example',policy:'DIRECT'};
    const last={...newRule(),type:'domain',values:'after.example',policy:'DIRECT'};
    const values=json?'[{"domain":["custom.example"],"action":"reject"},{"domain":["second.example"],"action":"route","outbound":"DIRECT"}]':client==='clash'?'- DOMAIN,custom.example,REJECT\n- DOMAIN,second.example,DIRECT':(client==='quantumultx'?'host':'DOMAIN')+',custom.example,REJECT\n'+(client==='quantumultx'?'host':'DOMAIN')+',second.example,DIRECT';
    config.rules=[first,{...newRule(),type:'custom',name:'手写规则',values},last,{...newRule(),type:'custom',enabled:false,values:'invalid'}];
    const result=compile(config,client);
    assert.deepEqual(result.errors,[],client);
    assert.ok(result.text.indexOf('before.example')<result.text.indexOf('custom.example'));
    assert.ok(result.text.indexOf('custom.example')<result.text.indexOf('second.example'));
    assert.ok(result.text.indexOf('second.example')<result.text.indexOf('after.example'));
    assert.match(result.text,json?/\/\/\s*invalid/:/#\s*(?:-\s*)?invalid/);
    if(json)assert.equal(parseJsonc(result.text).route.rules.find(r=>r.domain?.includes('custom.example')).action,'reject');
  }
});

test('Clash custom rules accept unprefixed multiline native rules',()=>{
  const config=defaultClient('clash');config.templateId='custom';
  config.rules=[{...newRule(),type:'custom',values:'DOMAIN,one.example,DIRECT\nDOMAIN,two.example,REJECT'}];
  const result=compile(config,'clash');
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(result.config.rules.slice(0,2),['DOMAIN,one.example,DIRECT','DOMAIN,two.example,REJECT']);
});

test('custom DNS JSON inserts objects in order and reports malformed fragments',()=>{
  const config=defaultClient('singbox');config.templateId='custom';
  config.dns.rules=[{id:'one',type:'custom',name:'手写 DNS',values:'[{"domain_suffix":["example.com"],"action":"route","server":"dns-local"},{"query_type":["AAAA"],"action":"reject"}]'}];
  const result=compile(config,'singbox');
  assert.deepEqual(result.errors,[]);
  assert.equal(parseJsonc(result.text).dns.rules.length,2);
  assert.equal(parseJsonc(result.text).dns.rules[1].action,'reject');
  config.dns.rules[0].values='{invalid';
  assert.ok(compile(config,'singbox').errors.some(e=>e.includes('手写 DNS')));
  config.dns.rules=[];
  config.rules=[{...newRule(),type:'custom',name:'手写分流',values:'{"route":{"rules":[]}}'}];
  config.rules[0].values='[]';
  assert.ok(compile(config,'singbox').errors.length);
});

test('rule choices show supported client field names without a custom rule option',()=>{
  for(const client of clients){
    const types=ruleTypesFor(client);
    assert.ok(!types.some(([type])=>type==='custom'));
    const domain=types.find(([type])=>type==='domain')[1];
    const field=client==='singbox'?'domain':client==='quantumultx'?'host':'DOMAIN';
    assert.match(domain,new RegExp('^'+field+'（[^）]+）$'));
    if(!['clash','singbox'].includes(client))assert.ok(!types.some(([type])=>type==='process_name'));
  }
});

test('multiple native YAML, JSON, and CONF fragments are validated and compiled in order',()=>{
  const clash=createPreset('clash','routing');
  clash.nativeExtensionEntries.dns=[
    {id:'first',name:'上游',values:'dns:\n  nameserver:\n    - https://9.9.9.9/dns-query'},
    {id:'second',name:'缓存',values:'profile:\n  store-selected: true'},
  ];
  const yaml=compile(clash,'clash');
  assert.deepEqual(yaml.errors,[]);
  assert.deepEqual(yaml.config.dns.nameserver,['https://9.9.9.9/dns-query']);
  assert.equal(yaml.config.profile['store-selected'],true);

  const singbox=createPreset('singbox','routing');
  singbox.nativeExtensionEntries.dns=[{id:'first',name:'DNS',values:'{"dns":{"independent_cache":true}}'}];
  const json=compile(singbox,'singbox');
  assert.deepEqual(json.errors,[]);
  assert.equal(JSON.parse(json.text).dns.independent_cache,true);

  const loon=createPreset('loon','routing');
  loon.nativeExtensionEntries.mitm=[{id:'first',name:'Rewrite',values:'[Rewrite]\n^https://example.com/old url 302 https://example.com/new'}];
  const conf=compile(loon,'loon');
  assert.deepEqual(conf.errors,[]);
  assert.match(conf.text,/\[Rewrite\][\s\S]*https:\/\/example\.com\/new/);
});

test('editable client configurations and native fragments reject malformed formats',()=>{
  assert.deepEqual(validateConfigText('clash','dns:\n  enable: true').errors,[]);
  assert.ok(validateConfigText('clash','dns: [').errors.length);
  assert.deepEqual(validateConfigText('singbox','{"dns":{"rules":[]}}').errors,[]);
  assert.ok(validateConfigText('singbox','{"dns": [}').errors.length);
  assert.deepEqual(validateConfigText('loon','[Rewrite]\n^https://example.com/old 302').errors,[]);
  assert.ok(validateConfigText('loon','rewrite_local =').errors.length);
  assert.deepEqual(validateConf('[MITM]\nhostname = example.com')['MITM'],['hostname = example.com']);
});

test('section extraction keeps native INI groups while excluding unrelated sections',()=>{
  const config=createPreset('loon','routing');
  const compiled=compile(config,'loon',{mode:'template'});
  const dns=extractConfigSection(compiled,'loon','dns');
  const groups=extractConfigSection(compiled,'loon','groups');
  assert.match(dns.text,/\[General\]/);
  assert.match(dns.text,/dns-server =/);
  assert.doesNotMatch(dns.text,/\[Proxy Group\]/);
  assert.match(groups.text,/\[Proxy Group\]/);
  assert.doesNotMatch(groups.text,/\[General\]/);
  const singbox=createPreset('singbox','routing');
  const mitm=extractConfigSection(compile(singbox,'singbox',{mode:'template'}),'singbox','mitm');
  assert.equal(mitm.text,'');
});

test('section previews expose only native sections for every supported client',()=>{
  for(const client of clients){
    const config=createPreset(client,'routing');
    const compiled=compile(config,client,{mode:'template'});
    assert.deepEqual(compiled.errors,[],client);
    const dns=extractConfigSection(compiled,client,'dns');
    const rules=extractConfigSection(compiled,client,'rules');
    assert.deepEqual(dns.errors,[],client+' DNS');
    assert.deepEqual(rules.errors,[],client+' rules');
    assert.ok(dns.text.length>0,client+' DNS output');
    assert.ok(rules.text.length>0,client+' rules output');
    if(compiled.config){
      assert.ok(Object.keys(JSON.parse(JSON.stringify(dns.config || {}))).length>0,client+' DNS keys');
      assert.ok(Object.keys(rules.config || {}).length>0,client+' rule keys');
      assert.equal(extractConfigSection(compiled,client,'mitm').text,'',client+' unsupported MITM');
    }else{
      const sections=Object.keys(parseIni(dns.text)).map(name=>name.toLowerCase());
      assert.ok(sections.every(name=>['dns','general','host'].includes(name)),client+' DNS isolation');
      const ruleSections=Object.keys(parseIni(rules.text)).map(name=>name.toLowerCase());
      assert.ok(ruleSections.every(name=>['rule','remote rule','filter_local','filter_remote'].includes(name)),client+' rule isolation');
    }
  }
});

test('saved section edits replace their native section in generated output and stay out of automatic storage',()=>{
  for(const client of ['singbox','clash','loon']){
    const config=createPreset(client,'routing');
    config.sectionOverrides={dns:client==='singbox'?' {"dns":{"servers":[],"final":"custom-dns"}}':client==='clash'?'dns:\n  enable: false\n  nameserver: [9.9.9.9]':'[General]\ndns-server = 9.9.9.9'};
    const result=compile(config,client,{mode:'template'});
    assert.deepEqual(result.errors,[],client);
    if(client==='singbox'){
      assert.deepEqual(result.config.dns,{servers:[],final:'custom-dns'});
      assert.ok(result.config.route.rules.length);
    }else if(client==='clash'){
      assert.deepEqual(result.config.dns,{enable:false,nameserver:['9.9.9.9']});
      assert.ok(result.config.rules.length);
    }else{
      assert.deepEqual(parseIni(result.text).General,['dns-server = 9.9.9.9']);
      assert.ok(parseIni(result.text).Rule.length);
    }
    assert.deepEqual(stripSecrets({clients:{[client]:config}}).clients[client].sectionOverrides,{});
  }
});

test('MITM fragments preserve separate rewrite sources with URL queries and unified secret redaction blocks leakage',()=>{
  const project=newProject(),config=project.clients.quantumultx;
  config.templateId='custom';
  config.nativeExtensionEntries.mitm=[
    {id:'rr-1',name:'远程一',remote:true,values:'[rewrite_remote]\nhttps://example.com/rewrite?source=first, tag=one'},
    {id:'rr-2',name:'远程二',remote:true,values:'[rewrite_remote]\nhttps://example.com/rewrite?source=second, tag=two'},
    {id:'rl-1',name:'本地重写',values:'[rewrite_local]\n^https://example.com/old url 302 https://example.com/new'},
    {id:'m-host',name:'MITM',values:'[mitm]\nhostname = example.com'},
  ];
  const validated=validateProject(project).clients.quantumultx;
  assert.equal(validated.nativeExtensionEntries.mitm.length,4);
  const result=compile(validated,'quantumultx');
  assert.deepEqual(result.errors,[]);
  assert.equal(parseIni(result.text).rewrite_remote.length,2);
  assert.deepEqual(parseIni(result.text).rewrite_local,['^https://example.com/old url 302 https://example.com/new']);
  assert.throws(()=>validateConf('[Rewrite]\n^example url reject\n[Malformed'),/第 3 行/);

  // Unified secret detection covers all credential formats without false positives
  for (const sample of [
    '[mitm]\np12 = certificate',
    '[MitM]\nca-p12 = cert\nca-passphrase = secret',
    '{"api_key":"k123"}',
    'api-key: k123',
    '{"private_key":"abc","pre_shared_key":"def"}',
    'private-key: abc',
    '{"private_key_passphrase":"pw"}',
    '{"uuid":"1111-2222"}',
    '{"psk":"shared"}',
    '{"auth":"secret"}',
    '{"auth_str":"secret"}',
    '{"credentials":"secret"}',
    'authentication:\n  - alice:secret',
    '{"accounts":[{"user":"a","pass":"secret"}]}',
    '-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----',
    '[server_remote]\nhttps://sub.example.com/secret-token, tag=MySub',
    '[Proxy]\nHK = ss, 1.2.3.4, 443',
  ]) {
    assert.equal(hasSensitiveText(sample), true, 'expected sensitive: ' + sample);
  }
  for (const benign of [
    '[General]\nbypass-tun = 192.168.0.0/16\nbypass-system = true',
    'skip-auth-prefixes:\n  - 127.0.0.1/8',
    'dns:\n  nameserver:\n    - https://9.9.9.9/dns-query',
    '{"dns":{"independent_cache":true}}',
    '[rewrite_remote]\nhttps://example.com/rewrite?source=first, tag=one',
    '[mitm]\nhostname = example.com',
  ]) {
    assert.equal(hasSensitiveText(benign), false, 'expected benign: ' + benign);
  }
  assert.ok(SENSITIVE_TEXT_RE instanceof RegExp);

  // stripSecrets & publicTemplate scrub nested native objects, type-switched groups, and legacy keys
  validated.nativeExtensionEntries.mitm.push({id:'secret-p12',name:'证书',values:'[mitm]\np12 = certificate'});
  validated.nativeExtensionEntries.general=[{id:'secret-key',name:'私钥',values:'{"private_key":"leaked-key","api_key":"leaked-api"}'}];
  validated.groups[0].password='stale-pass';
  validated.groups[0].nativeObject={type:'selector',nested:{pre_shared_key:'psk-leak',tls:{private_key:'pem-leak'},safe:'keep'}};
  validated.advanced='{"secret":"legacy-adv"}';
  validated.nativeExtensions={panel:'secret: legacy-ext'};
  validated.nativeIni='[mitm]\np12 = legacy-ini';

  const saved=stripSecrets({clients:{quantumultx:validated},subscriptions:[]}).clients.quantumultx;
  assert.equal(saved.nativeExtensionEntries.mitm.at(-1).values,'');
  assert.equal(saved.nativeExtensionEntries.general[0].values,'');
  assert.equal(saved.nativeExtensionEntries.mitm[0].values,validated.nativeExtensionEntries.mitm[0].values);
  assert.equal(saved.groups[0].password,'');
  assert.equal(saved.groups[0].nativeObject.nested.pre_shared_key,undefined);
  assert.equal(saved.groups[0].nativeObject.nested.tls.private_key,undefined);
  assert.equal(saved.groups[0].nativeObject.nested.safe,'keep');
  assert.equal('advanced' in saved,false);
  assert.equal('nativeExtensions' in saved,false);
  assert.equal('nativeIni' in saved,false);

  const pub=publicTemplate(validated);
  assert.equal(pub.nativeExtensionEntries.general[0].values,'');
  const scrubbedObj=stripSensitiveObject({a:{api_key:'x',credentials:'y',ok:1}});
  assert.deepEqual(scrubbedObj,{a:{ok:1}});
});

test('sing-box 1.15 omits removed block/dns outbounds, compiles ad blocking via action reject, and reports structured error sections',()=>{
  for(const mode of ['routing','simple']){
    const config=createPreset('singbox',mode);
    const result=compile(config,'singbox',{mode:'template'});
    assert.deepEqual(result.errors,[]);
    const out=result.config;
    assert.ok(!out.outbounds.some(o=>o.type==='block'||o.type==='dns'),`no block/dns outbound in ${mode}`);
    assert.ok(!out.outbounds.some(o=>(o.outbounds||[]).includes('🔴 REJECT')),`no REJECT inside selector in ${mode}`);
    const adsRule=out.route.rules.find(r=>[r.rule_set].flat().includes('Anti-AD'));
    if (mode === 'routing') {
      assert.equal(adsRule?.action, 'reject');
      assert.equal(adsRule.outbound, undefined);
    } else assert.equal(adsRule, undefined);
  }

  // Putting REJECT in a sing-box selector produces structured groups error
  const badGroup=createPreset('singbox','routing');
  badGroup.groups[0].members.push('REJECT');
  const groupRes=compile(badGroup,'singbox',{mode:'template'});
  assert.ok(groupRes.errors.length>0);
  assert.ok(groupRes.errorDetails.some(d=>d.section==='groups'&&d.message.includes('block')));

  // Injecting a block outbound or TUN stack via nativeExtensionEntries is rejected with accurate section
  const badExt=createPreset('singbox','routing');
  badExt.nativeExtensionEntries.groups=[{id:'blk-ext',name:'block',values:'{"outbounds":[{"type":"block","tag":"blk"}]}'}];
  const extRes=compile(badExt,'singbox',{mode:'template'});
  assert.ok(extRes.errors.length>0);
  assert.equal(extRes.errorDetails[0].section,'groups');

  const badTun=createPreset('singbox','routing');
  badTun.nativeExtensionEntries.inbounds=[{id:'tun-ext',name:'stack',values:'{"inbounds":[{"type":"tun","tag":"tun-in","stack":"mixed"}]}'}];
  const tunRes=compile(badTun,'singbox',{mode:'template'});
  assert.ok(tunRes.errors.length>0);
  assert.equal(tunRes.errorDetails[0].section,'inbounds');

  // Verify structured errorDetails across multiple sections without regex guessing
  const broken=defaultClient('singbox');
  broken.templateId=null;
  broken.final='MISSING_GROUP';
  broken.dns.final='MISSING_DNS';
  broken.inbounds[0].port=99999;
  const brokenRes=compile(broken,'singbox',{mode:'full'});
  const sections=new Set(brokenRes.errorDetails.map(d=>d.section));
  assert.ok(sections.has('subscriptions'));
  assert.ok(sections.has('rules'));
  assert.ok(sections.has('dns'));
  assert.ok(sections.has('inbounds'));
});

test('rule type labels drop redundant English/Chinese duplicates and section previews scope warnings to the active section',()=>{
  assert.equal(ruleTypeLabel('ip_cidr','clash'),'IP-CIDR');
  assert.equal(ruleTypeLabel('ip_cidr','singbox'),'ip_cidr');
  assert.equal(ruleTypeLabel('ip_cidr','quantumultx'),'ip-cidr / ip6-cidr');
  assert.equal(ruleTypeLabel('user_agent','loon'),'USER-AGENT');
  assert.equal(ruleTypeField('ruleset','clash'),'RULE-SET');
  assert.equal(ruleTypeField('ruleset','singbox'),'rule_set');

  const config=createPreset('clash','routing');
  config.panel.enabled=true;
  config.panel.secret='';
  const fullCompiled=compile(config,'clash',{mode:'template'});
  assert.ok(fullCompiled.warnings.some(w=>w.includes('面板 token 为空')));
  assert.ok(fullCompiled.warnings.some(w=>w.includes('无订阅节点的基础模板')));

  const dnsSection=extractConfigSection(fullCompiled,'clash','dns');
  assert.deepEqual(dnsSection.warnings,[]);

  const panelSection=extractConfigSection(fullCompiled,'clash','panel');
  assert.equal(panelSection.warnings.length,1);
  assert.match(panelSection.warnings[0],/面板 token 为空/);
});

test('sing-box 1.15 route and DNS rules compile explicit action fields and action-specific options',()=>{
  const config=defaultClient('singbox');
  config.templateId='custom';
  config.rules=[
    {...newRule(),type:'all',action:'sniff',sniffer:'tls\nhttp',actionTimeout:'300ms'},
    {...newRule(),type:'protocol',values:'dns',action:'hijack-dns'},
    {...newRule(),type:'domain_suffix',values:'ads.example',action:'reject',rejectMethod:'drop',noDrop:true},
    {...newRule(),type:'domain_suffix',values:'resolve.example',action:'resolve',resolveServer:'dns-local',resolveStrategy:'prefer_ipv4'},
    {...newRule(),type:'domain_suffix',values:'bypass.example',action:'bypass',policy:'DIRECT'},
    {...newRule(),type:'domain_suffix',values:'opt.example',action:'route-options'},
  ];
  config.dns.rules=[
    {id:'dr1',type:'domain_suffix',values:'block.example',action:'reject',rejectMethod:'drop',noDrop:true},
    {id:'dr2',type:'domain_suffix',values:'opt.example',action:'route-options',disableCache:true},
    {id:'dr3',type:'domain',values:'fixed.example',action:'predefined',rcode:'NOERROR',answer:'fixed.example. IN A 127.0.0.1'},
  ];
  const result=compile(config,'singbox',{mode:'template'});
  assert.deepEqual(result.errors,[]);
  const rules=result.config.route.rules;
  assert.deepEqual(rules[0],{action:'sniff',sniffer:['tls','http'],timeout:'300ms'});
  assert.deepEqual(rules[1],{protocol:['dns'],action:'hijack-dns'});
  assert.deepEqual(rules[2],{domain_suffix:['ads.example'],action:'reject',method:'drop',no_drop:true});
  assert.deepEqual(rules[3],{domain_suffix:['resolve.example'],action:'resolve',server:'dns-local',strategy:'prefer_ipv4'});
  assert.deepEqual(rules[4],{domain_suffix:['bypass.example'],action:'bypass',outbound:'DIRECT'});
  assert.deepEqual(rules[5],{domain_suffix:['opt.example'],action:'route-options'});

  const dnsRules=result.config.dns.rules;
  assert.equal(dnsRules[0].action,'reject');
  assert.equal(dnsRules[0].method,'drop');
  assert.equal(dnsRules[0].no_drop,true);
  assert.equal(dnsRules[0].server,undefined);
  assert.equal(dnsRules[1].action,'route-options');
  assert.equal(dnsRules[1].disable_cache,true);
  assert.equal(dnsRules[1].server,undefined);
  assert.equal(dnsRules[2].action,'predefined');
  assert.equal(dnsRules[2].rcode,'NOERROR');
  assert.deepEqual(dnsRules[2].answer,['fixed.example. IN A 127.0.0.1']);

  // Invalid resolve server is caught with structured rules section
  config.rules[3].resolveServer='missing-dns';
  const bad=compile(config,'singbox',{mode:'template'});
  assert.ok(bad.errors.length>0);
  assert.equal(bad.errorDetails[0].section,'rules');
});

test('sing-box blank action omits action key, full outbounds compile cleanly with dial fields and secret stripping',()=>{
  const config=defaultClient('singbox');
  config.templateId='custom';
  config.rules=[
    {...newRule(),type:'domain_suffix',values:'plain.example',action:'',policy:'PROXY'},
  ];
  config.dns.rules=[
    {id:'dr-blank',type:'domain_suffix',values:'dns-plain.example',action:'',server:'dns-local'},
  ];
  config.groups=[
    {id:'g-sel',name:'PROXY',type:'select',includeSubscriptions:[],members:['DIRECT','direct-custom','socks-out'],defaultMember:'direct-custom',interruptExistConnections:false,nativeObject:{type:'selector',tag:'PROXY',interrupt_exist_connections:true,url:'stale'}},
    {id:'g-ut',name:'AUTO',type:'url-test',includeSubscriptions:[],members:['DIRECT'],url:'https://cp.cloudflare.com',interval:'5m0s',tolerance:80,idleTimeout:'30m',interruptExistConnections:true,nativeObject:{type:'selector',default:'stale'}},
    {id:'g-dir',name:'direct-custom',type:'direct',bindInterface:'eth0',routingMark:'255',tcpFastOpen:true,domainResolver:'dns-local',networkStrategy:'prefer_ipv4'},
    {id:'g-socks',name:'socks-out',type:'socks',server:'127.0.0.1',serverPort:1080,username:'alice',password:'top-secret',detour:'direct-custom',values:'{"version":"5"}'},
  ];
  const result=compile(config,'singbox',{mode:'template'});
  assert.deepEqual(result.errors,[]);
  const routeRule=result.config.route.rules[0];
  assert.equal('action' in routeRule,false);
  assert.equal(routeRule.outbound,'PROXY');
  const dnsRule=result.config.dns.rules[0];
  assert.equal('action' in dnsRule,false);
  assert.equal(dnsRule.server,'dns-local');

  const sel=result.config.outbounds.find(o=>o.tag==='PROXY');
  assert.equal(sel.type,'selector');
  assert.equal(sel.default,'direct-custom');
  assert.equal('interrupt_exist_connections' in sel,false);
  assert.equal('url' in sel,false);

  const ut=result.config.outbounds.find(o=>o.tag==='AUTO');
  assert.equal(ut.type,'urltest');
  assert.equal(ut.interval,'5m0s');
  assert.equal(ut.tolerance,80);
  assert.equal(ut.idle_timeout,'30m');
  assert.equal(ut.interrupt_exist_connections,true);
  assert.equal('default' in ut,false);

  const dir=result.config.outbounds.find(o=>o.tag==='direct-custom');
  assert.equal(dir.type,'direct');
  assert.equal(dir.bind_interface,'eth0');
  assert.equal(dir.routing_mark,255);
  assert.equal(dir.tcp_fast_open,true);
  assert.equal(dir.domain_resolver,'dns-local');

  const socks=result.config.outbounds.find(o=>o.tag==='socks-out');
  assert.equal(socks.type,'socks');
  assert.equal(socks.server,'127.0.0.1');
  assert.equal(socks.server_port,1080);
  assert.equal(socks.version,'5');
  assert.equal(socks.detour,'direct-custom');

  // Secrets on protocol outbounds are stripped while keeping direct/selector intact
  const stripped=stripSecrets({clients:{singbox:config},subscriptions:[]}).clients.singbox;
  const strippedSocks=stripped.groups.find(g=>g.id==='g-socks');
  assert.equal(strippedSocks.password,'');
  assert.equal(strippedSocks.username,'');
  assert.equal(stripped.groups.find(g=>g.id==='g-dir').bindInterface,'eth0');
});

test('policy groups filter nodes by selected subscriptions and regex while stripping internal _subIds',()=>{
  const config=defaultClient('singbox');
  config.templateId='custom';
  config.nodes=[
    {type:'socks',tag:'HK-01',server:'1.1.1.1',server_port:1080,_subIds:['sub-a']},
    {type:'socks',tag:'US-Expire',server:'1.1.1.2',server_port:1080,_subIds:['sub-a']},
    {type:'socks',tag:'JP-01',server:'1.1.1.3',server_port:1080,_subIds:['sub-b']},
    {type:'socks',tag:'Manual-HK',server:'1.1.1.4',server_port:1080,_subIds:[SUBSCRIPTION_MANUAL_ID]},
  ];
  config.groups=[
    {id:'g1',name:'SubA-HK',type:'select',includeSubscriptions:['sub-a'],filter:'(?i)hk|us',excludeFilter:'(?i)expire',members:['DIRECT']},
    {id:'g2',name:'All-NoExpire',type:'select',includeSubscriptions:[SUBSCRIPTION_ALL_ID],filter:'',excludeFilter:'Expire',members:[]},
    {id:'g3',name:'ManualOnly',type:'select',includeSubscriptions:[SUBSCRIPTION_MANUAL_ID],filter:'',excludeFilter:'',members:[]},
  ];
  config.final='SubA-HK';
  config.ruleDownload='SubA-HK';
  const result=compile(config,'singbox',{mode:'full'});
  assert.deepEqual(result.errors,[]);
  const g1=result.config.outbounds.find(o=>o.tag==='SubA-HK');
  assert.deepEqual(g1.outbounds,['HK-01','DIRECT']);
  const g2=result.config.outbounds.find(o=>o.tag==='All-NoExpire');
  assert.deepEqual(g2.outbounds,['HK-01','JP-01','Manual-HK']);
  const g3=result.config.outbounds.find(o=>o.tag==='ManualOnly');
  assert.deepEqual(g3.outbounds,['Manual-HK']);
  // Internal _subIds must never leak into compiled outbounds
  for(const o of result.config.outbounds){
    assert.equal('_subIds' in o,false);
    assert.equal('_subId' in o,false);
  }
});

test('Clash and sing-box keep explicit members and subscription filters through section editing', () => {
  for (const client of ['clash', 'singbox']) {
    const config = defaultClient(client);
    const group = config.groups[0];
    Object.assign(group, {
      includeSubscriptions: ['asia'],
      filter: '香港|HK',
      excludeFilter: '过期|Expire',
      members: ['HK-Expire', 'DIRECT'],
    });
    config.nodes = [
      ['HK-01', 'asia'], ['HK-Expire', 'asia'], ['JP-01', 'asia'], ['HK-02', 'other'],
    ].map(([label, source]) => ({
      type: 'socks5',
      [client === 'clash' ? 'name' : 'tag']: label,
      _subIds: [source],
    }));
    const result = compile(config, client, { mode: 'full' });
    assert.deepEqual(result.errors, [], client);
    if (client === 'clash') {
      assert.deepEqual(result.config['proxy-groups'][0].proxies, ['HK-01', 'HK-Expire', 'DIRECT']);
      assert.equal(result.config['proxy-groups'][0].filter, undefined);
      group.use = 'provider-a';
      const withProvider = compile(config, client, { mode: 'full' });
      assert.equal(withProvider.config['proxy-groups'][0].filter, group.filter);
      const nativeExclusion = new RegExp(withProvider.config['proxy-groups'][0]['exclude-filter']);
      assert.match('Remote-HK-Expire', nativeExclusion);
      assert.doesNotMatch('HK-Expire', nativeExclusion);
      group.use = '';
    } else {
      const outbound = result.config.outbounds.find(({ tag }) => tag === group.name);
      assert.deepEqual(outbound.outbounds, ['HK-01', 'HK-Expire', 'DIRECT']);
    }

    const text = extractConfigSection(result, client, 'groups').text;
    const synced = syncSectionToConfig(client, 'groups', text, config);
    assert.equal(synced.exactMatch, true, client);
    const syncedGroup = synced.config.groups.find(({ name }) => name === group.name);
    assert.deepEqual(syncedGroup.includeSubscriptions, ['asia']);
    assert.deepEqual(syncedGroup.members, ['HK-Expire', 'DIRECT']);
    assert.equal(syncedGroup.filter, group.filter);
    assert.equal(syncedGroup.excludeFilter, group.excludeFilter);
  }
});

test('full compile reports invalid regex, empty matches and a filtered-out sing-box default in groups', () => {
  const clash = createPreset('clash', 'simple');
  Object.assign(clash.groups[0], { filter: 'JP', members: [] });
  let result = compile(clash, 'clash', { mode: 'full' });
  assert.equal(result.errorDetails[0].section, 'groups');
  assert.match(result.errors[0], /没有匹配的节点或额外成员/);
  clash.groups[0].use = 'provider-a';
  assert.deepEqual(compile(clash, 'clash', { mode: 'full' }).errors, []);

  const config = createPreset('singbox', 'simple');
  const group = config.groups[0];
  config.nodes = [{ type: 'socks', tag: 'HK-01' }];
  const compileFull = () => compile(config, 'singbox', { mode: 'full' });

  Object.assign(group, { filter: '[', members: [] });
  result = compileFull();
  assert.equal(result.errorDetails[0].section, 'groups');
  assert.match(result.errors[0], /正则表达式无效/);

  group.filter = 'JP';
  result = compileFull();
  assert.equal(result.errorDetails[0].section, 'groups');
  assert.match(result.errors[0], /没有匹配的节点或额外成员/);

  group.members = ['DIRECT'];
  group.defaultMember = 'HK-01';
  result = compileFull();
  assert.equal(result.errorDetails[0].section, 'groups');
  assert.match(result.errors[0], /默认成员不在筛选结果中/);
});

test('Clash uses HTTP providers for selected feeds and keeps only imported nodes inline', () => {
  const client = 'clash';
  const config = defaultClient(client);
  const remoteSubscriptions = [
    { id: 'asia', name: 'Asia', url: 'https://example.com/asia' },
    { id: 'us', name: 'US', url: 'https://example.com/us' },
  ];
  Object.assign(config.groups[0], {
    includeSubscriptions: ['asia', SUBSCRIPTION_MANUAL_ID],
    filter: '(?i)hk',
    excludeFilter: 'Expire',
    members: [],
  });
  config.nodes = [
    { name: 'HK-Remote', type: 'socks5', _subIds: ['asia'] },
    { name: 'HK-Imported', type: 'socks5', _subIds: [SUBSCRIPTION_MANUAL_ID, 'asia'] },
    { name: 'HK-Expire', type: 'socks5' },
  ];

  const options = { mode: 'full', remoteSubscriptions };
  const result = compile(config, client, options);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(Object.keys(result.config['proxy-providers']), ['Asia', 'US']);
  assert.equal(result.config['proxy-providers'].Asia.type, 'http');
  assert.equal(result.config['proxy-providers'].Asia.url, remoteSubscriptions[0].url);
  assert.deepEqual(result.config.proxies.map(({ name }) => name), ['HK-Imported', 'HK-Expire']);
  assert.deepEqual(result.config['proxy-groups'][0], {
    name: 'PROXY', type: 'select', proxies: ['HK-Imported'],
    use: ['Asia'], filter: '(?i)hk', 'exclude-filter': 'Expire',
  });
  const section = extractConfigSection(result, client, 'groups').text;
  const synced = syncSectionToConfig(client, 'groups', section, config, remoteSubscriptions);
  assert.equal(synced.exactMatch, true);
  assert.deepEqual(synced.config.groups[0].includeSubscriptions, ['asia', SUBSCRIPTION_MANUAL_ID]);
  assert.equal(synced.config.groups[0].use, '');
  assert.doesNotMatch(compile(config, client, { remoteSubscriptions }).text, /example\.com\/asia/);
  config.nativeExtensionEntries = { groups: [{ values: section }] };
  const redacted = stripSecrets({ clients: { clash: config }, subscriptions: remoteSubscriptions });
  assert.equal(redacted.clients.clash.nativeExtensionEntries.groups[0].values, '');
});

test('Xray regex balancers select exact outbounds despite overlapping tag prefixes', () => {
  const config = createPreset('xray', 'simple');
  config.nodes = [
    { tag: 'HK', protocol: 'socks', _subIds: ['asia'] },
    { tag: 'HK-Expire', protocol: 'socks', _subIds: ['asia'] },
    { tag: 'HK-Other', protocol: 'socks', _subIds: ['other'] },
    { tag: 'HK-Manual', protocol: 'socks' },
  ];
  config.final = 'regional';
  config.balancers = [{
    id: 'b1', tag: 'regional', strategy: 'random',
    includeSubscriptions: ['asia', SUBSCRIPTION_MANUAL_ID],
    filter: '(?i)hk', excludeFilter: 'Expire',
  }];
  const result = compile(config, 'xray', { mode: 'full' });
  assert.deepEqual(result.errors, []);
  const balancer = result.config.routing.balancers[0];
  const [alias] = balancer.selector;
  assert.notEqual(alias, 'HK');
  assert.deepEqual(result.config.outbounds
    .filter(({ tag }) => balancer.selector.some((prefix) => tag.startsWith(prefix)))
    .map(({ tag }) => tag), ['HK-Manual', alias]);
  assert.deepEqual(result.config.outbounds.find(({ tag }) => tag === alias), {
    ...result.config.outbounds[0], tag: alias,
  });
  assert.equal(result.config.routing.rules.at(-1).balancerTag, 'regional');
  const section = extractConfigSection(result, 'xray', 'rules').text;
  const synced = syncSectionToConfig('xray', 'rules', section, config);
  assert.equal(synced.exactMatch, true);
  assert.equal(synced.config.balancers[0].excludeFilter, 'Expire');
  config.balancers[0].filter = '[';
  assert.equal(compile(config, 'xray', { mode: 'full' }).errorDetails[0].section, 'groups');
});

test('iOS configs use client-specific remote regex and compile matching local nodes', () => {
  const remoteSubscriptions = [
    { id: 'asia', name: 'Asia (A+B)', url: 'https://example.com/asia' },
    { id: 'other', name: 'Other', url: 'https://example.com/other' },
  ];
  for (const client of ['loon', 'quantumultx', 'shadowrocket']) {
    const config = createPreset(client, 'simple');
    const group = config.groups[0];
    Object.assign(group, {
      includeSubscriptions: ['asia', SUBSCRIPTION_MANUAL_ID],
      filter: '香港|HK',
      excludeFilter: '过期|Expire',
    });
    config.nodes = ['Local-HK', 'Local-HK-Expire'].map((name) => ({
      name, _subIds: [SUBSCRIPTION_MANUAL_ID], _native: `ss=example.com:443, tag=${name}`,
    }));
    const result = compile(config, client, { mode: 'full', remoteSubscriptions });
    assert.deepEqual(result.errors, [], client);
    const ini = parseIni(result.text);
    const line = (ini.policy || ini['Proxy Group'])[0];
    assert.match(line, /(?:^|, )Local-HK(?:,|$)/, client);
    assert.doesNotMatch(line, /Local-HK-Expire|Other/, client);
    if (client === 'shadowrocket') {
      assert.equal(ini['Remote Proxy'], undefined);
      assert.equal(ini['Remote Filter'], undefined);
      assert.match(line, /^🟣 Default = select, Local-HK, PROXY, /);
      continue;
    }
    const pattern = client === 'loon'
      ? ini['Remote Filter'][0].match(/FilterKey="([^"]+)"/)[1]
      : line.match(/server-tag-regex=([^,]+)/)[1];
    const regex = new RegExp(pattern);
    assert.match('香港 01', regex);
    assert.match('HK 02', regex);
    assert.doesNotMatch('HK-Expire', regex);
    assert.doesNotMatch('JP 01', regex);
    if (client === 'loon') {
      assert.match(line, /SubGraft-Filter-1/);
      assert.match(ini['Remote Filter'][0], /NameRegex,Asia \(A\+B\),/);
    } else {
      assert.match('Asia (A+B)', new RegExp(line.match(/resource-tag-regex=([^,]+)/)[1]));
    }
  }
});

test('disabled entries are emitted as comments in YAML, JSONC, and CONF while excluded from active config',()=>{
  const sb=defaultClient('singbox');
  sb.templateId='custom';
  sb.rules=[
    {...newRule(),type:'domain',values:'active.example',policy:'DIRECT'},
    {...newRule(),type:'domain',values:'muted.example',policy:'DIRECT',enabled:false},
  ];
  const sbRes=compile(sb,'singbox');
  assert.deepEqual(sbRes.errors,[]);
  assert.match(sbRes.text,/\/\/.*muted\.example/);
  assert.deepEqual(parseJsonc(sbRes.text),sbRes.config);
  assert.equal(sbRes.config.route.rules.length,1);
  assert.match(extractConfigSection(sbRes,'singbox','rules').text,/\/\/.*muted\.example/);

  const mh=defaultClient('clash');
  mh.templateId='custom';
  mh.rules=[
    {...newRule(),type:'domain',values:'active.example',policy:'DIRECT'},
    {...newRule(),type:'domain',values:'muted.example',policy:'DIRECT',enabled:false},
  ];
  const mhRes=compile(mh,'clash');
  assert.deepEqual(mhRes.errors,[]);
  assert.match(mhRes.text,/#\s*-\s*DOMAIN,muted\.example,DIRECT/);
  assert.equal(mhRes.config.rules.some(r=>r.includes('muted.example')),false);

  const loon=defaultClient('loon');
  loon.templateId='custom';
  loon.rules=[
    {...newRule(),type:'domain',values:'active.example',policy:'DIRECT'},
    {...newRule(),type:'domain',values:'muted.example',policy:'DIRECT',enabled:false},
  ];
  const loonRes=compile(loon,'loon');
  assert.deepEqual(loonRes.errors,[]);
  assert.match(loonRes.text,/#\s*DOMAIN,muted\.example,DIRECT/);
  assert.equal(parseIni(loonRes.text).Rule.some(r=>r.includes('muted.example')),false);
  assert.match(extractConfigSection(loonRes,'loon','rules').text,/#\s*DOMAIN,muted\.example,DIRECT/);
});

test('Quantumult X DNS flags, server lines, general fields, and MITM toggle do not duplicate or leak stale nativeIni lines',()=>{
  const qx=createPreset('quantumultx','routing');
  // Enabled: no-system & no-ipv6 appear exactly ONCE, and all server/policy lines survive intact
  qx.dns.servers='223.5.5.5\n119.29.29.29\n114.114.114.114';
  qx.dns.noSystem=true;
  qx.dns.noIpv6=true;
  const onRes=compile(qx,'quantumultx',{mode:'template'});
  assert.deepEqual(onRes.errors,[]);
  const onDns=parseIni(onRes.text).dns;
  assert.equal(onDns.filter(l=>l==='no-system').length,1);
  assert.equal(onDns.filter(l=>l==='no-ipv6').length,1);
  assert.ok(onDns.includes('server = 223.5.5.5'));
  assert.ok(onDns.includes('server = 119.29.29.29'));
  assert.ok(onDns.includes('server = 114.114.114.114'));

  // Disabled: no-system & no-ipv6 are completely absent, edited servers replace base servers cleanly
  qx.dns.noSystem=false;
  qx.dns.noIpv6=false;
  qx.dns.servers='9.9.9.9';
  qx.dns.doh='';
  qx.general.udpDropList='';
  qx.mitm.enabled=false;
  const offRes=compile(qx,'quantumultx',{mode:'template'});
  assert.deepEqual(offRes.errors,[]);
  const offIni=parseIni(offRes.text);
  assert.equal(offIni.dns.filter(l=>l==='no-system').length,0);
  assert.equal(offIni.dns.filter(l=>l==='no-ipv6').length,0);
  assert.ok(offIni.dns.includes('server = 9.9.9.9'));
  assert.ok(!offIni.dns.some(l=>/^server\s*=\s*223\.5\.5\.5/.test(l)));
  assert.ok(!offIni.dns.some(l=>/^doh-server\s*=/.test(l)));
  assert.ok(!offIni.general.some(l=>/^udp_drop_list\s*=/.test(l)));
  assert.equal('mitm' in offIni,false);
});

test('sing-box clears stale nativeBase fields on edit/type-switch and requires nodes for built-in full exports',()=>{
  const sb=createPreset('singbox','routing');
  sb.panel.enabled=true;
  sb.panel.ui='';
  sb.panel.url='';
  sb.panel.downloadDetour='';
  sb.panel.defaultMode='';
  sb.panel.corsOrigins='';
  sb.panel.corsPrivateNetwork=false;
  const fakeipSrv=sb.dns.servers.find(s=>s.type==='fakeip');
  fakeipSrv.type='udp';
  fakeipSrv.server='223.5.5.5';
  const tunInb=sb.inbounds.find(i=>i.type==='tun');
  tunInb.type='socks';
  tunInb.listen='127.0.0.1';
  tunInb.port=1088;
  const sbRes=compile(sb,'singbox',{mode:'template'});
  assert.deepEqual(sbRes.errors,[]);
  const api=sbRes.config.experimental.clash_api;
  assert.equal('external_ui' in api,false);
  assert.equal('external_ui_download_url' in api,false);
  assert.equal('access_control_allow_origin' in api,false);
  const switchedDns=sbRes.config.dns.servers.find(s=>s.tag===fakeipSrv.tag);
  assert.equal('inet4_range' in switchedDns,false);
  assert.equal('inet6_range' in switchedDns,false);
  const switchedInb=sbRes.config.inbounds.find(i=>i.tag===tunInb.tag);
  assert.equal(switchedInb.type,'socks');
  assert.equal('mtu' in switchedInb,false);
  assert.equal('auto_route' in switchedInb,false);

  for(const client of Object.keys(CLIENTS)){
    const cfg=createPreset(client,'routing');
    if (client === 'shadowrocket') {
      assert.equal(cfg.excludeSubscriptionNodes, true, 'shadowrocket defaults to manual-only nodes');
      const manualOnlyRes = compile(cfg, client, { mode: 'full' });
      assert.deepEqual(manualOnlyRes.errors, []);
      assert.equal(manualOnlyRes.warnings.length, 0);
      cfg.excludeSubscriptionNodes = false;
    }
    const res=compile(cfg,client,{mode:'full'});
    if (isSingboxClient(client)) {
      assert.match(res.errors.join('\n'), /没有可用代理节点/);
      assert.equal(res.text, '');
      continue;
    }
    assert.deepEqual(res.errors,[],client+' full mode with 0 nodes should not error');
    assert.ok(res.warnings.length>0,client+' full mode with 0 nodes should warn');
    assert.ok(res.text.length>100,client+' full mode with 0 nodes should emit config text');
  }
});





test('sing-box remaps http_clients detour on group rename, respects ruleDownload, clears DNS extras on type switch, and validates resolvers',()=>{
  const sb=createPreset('singbox','routing');
  const defGroup=sb.groups.find(g=>g.name==='🟣 Default');
  defGroup.name='MainProxy';
  for (const g of sb.groups) {
    g.members=(g.members||[]).map(m=>m==='🟣 Default'?'MainProxy':m);
    if (g.defaultMember==='🟣 Default') g.defaultMember='MainProxy';
  }
  for (const r of sb.rules) if (r.policy==='🟣 Default') r.policy='MainProxy';
  for (const s of sb.dns.servers) if (s.detour==='🟣 Default') s.detour='MainProxy';
  sb.panel.downloadDetour='MainProxy';
  sb.final='MainProxy';
  sb.ruleDownload='DIRECT';
  const httpsSrv=sb.dns.servers.find(s=>s.type==='https');
  httpsSrv.native={...httpsSrv.native,tls:{enabled:true}};
  httpsSrv.type='udp';
  httpsSrv.server='223.5.5.5';
  const res=compile(sb,'singbox',{mode:'template'});
  assert.deepEqual(res.errors,[]);
  const httpClient=res.config.http_clients.find(h=>h.detour);
  assert.equal(httpClient.detour,'MainProxy');
  const firstSet=res.config.route.rule_set.find(s=>s.http_client);
  assert.equal(firstSet.http_client.detour,'🟢 DIRECT');
  const switchedDns=res.config.dns.servers.find(s=>s.tag===httpsSrv.tag);
  assert.equal('tls' in switchedDns,false);

  // Validation catches nonexistent ntpDomainResolver and defaultDomainResolver
  sb.general.ntpEnabled=true;
  sb.general.ntpDomainResolver='missing-ntp-dns';
  sb.route.defaultDomainResolver='missing-route-dns';
  const badRes=compile(sb,'singbox',{mode:'template'});
  assert.ok(badRes.errorDetails.some(d=>d.section==='general'&&d.message.includes('NTP')));
  assert.ok(badRes.errorDetails.some(d=>d.section==='rules'&&d.message.includes('默认域名解析器')));
});

test('section-sync round-trips panel UI clearing, optional DNS ports, ip_cidr DNS rules, Clash listener rules, and Xray extra tunnels',()=>{
  const sb=defaultClient('singbox');
  const sbDnsRes=syncSectionToConfig('singbox','dns',JSON.stringify({
    dns:{
      servers:[{type:'https',tag:'doh',server:'1.1.1.1',path:'/dns-query'}],
      rules:[{ip_cidr:['10.0.0.0/8'],server:'doh'}],
      final:'doh',
      reverse_mapping:true,
      disable_cache:false,
    },
  },null,2),sb);
  assert.equal(sbDnsRes.exactMatch,true);
  assert.equal(sbDnsRes.config.dns.servers[0].port,'');
  assert.equal(sbDnsRes.config.dns.rules[0].type,'ip_cidr');

  const sbPanel=createPreset('singbox','routing');
  sbPanel.panel.enabled=true;
  const sbPanelRes=syncSectionToConfig('singbox','panel',JSON.stringify({
    experimental:{clash_api:{external_controller:'127.0.0.1:9090',secret:''}},
  }),sbPanel);
  assert.equal(sbPanelRes.exactMatch,true);
  assert.equal(sbPanelRes.config.panel.ui,'');

  const mh=createPreset('clash','simple');
  mh.panel.enabled=true;
  const mhPanelRes=syncSectionToConfig('clash','panel','external-controller: 127.0.0.1:9090\nsecret: ""\n',mh);
  assert.equal(mhPanelRes.exactMatch,true);
  assert.equal(mhPanelRes.config.panel.ui,'');

  mh.listeners.push({id:'l1',type:'mixed',enabled:true,name:'m1',listen:'127.0.0.1',port:7895,udp:false,rule:'sub-r'});
  const mhInbText=extractConfigSection(compile(mh,'clash'),'clash','inbounds').text;
  const mhInbRes=syncSectionToConfig('clash','inbounds',mhInbText,mh);
  assert.equal(mhInbRes.exactMatch,true);
  assert.equal(mhInbRes.config.listeners[0].rule,'sub-r');
  assert.equal(mhInbRes.config.listeners[0].udp,false);

  const xr=createPreset('xray','simple');
  xr.inbound.dnsInbound=false;
  xr.extraInbounds.push({id:'t1',type:'tunnel',enabled:true,tag:'tun-fwd',listen:'127.0.0.1',port:1054,address:'8.8.8.8',targetPort:53,network:'tcp,udp'});
  const xrInbText=extractConfigSection(compile(xr,'xray'),'xray','inbounds').text;
  const xrInbRes=syncSectionToConfig('xray','inbounds',xrInbText,xr);
  assert.equal(xrInbRes.exactMatch,true);
  assert.equal(xrInbRes.config.inbound.dnsInbound,false);
  assert.equal(xrInbRes.config.extraInbounds.length,1);
});

test('Clash and sing-box presets populate AUTO excludeFilter and Clash template mode round-trips native filters', () => {
  const autoExclude = '官网|套餐|流量|到期|重置|剩余|过期|有效|网址|订阅';
  for (const client of ['clash', 'singbox']) {
    for (const mode of ['simple', 'routing']) {
      const preset = createPreset(client, mode);
      const auto = preset.groups.find((g) => g.name === '🟡 AUTO');
      assert.equal(auto.excludeFilter, autoExclude, client + ' ' + mode + ' AUTO excludeFilter');
    }
  }
  const mh = createPreset('clash', 'routing');
  const compiled = compile(mh, 'clash', { mode: 'template' });
  assert.deepEqual(compiled.errors, []);
  const autoGroup = compiled.config['proxy-groups'].find((g) => g.name === '🟡 AUTO');
  assert.equal(autoGroup['include-all'], true);
  assert.equal(autoGroup['exclude-filter'], autoExclude);
  const hkGroup = compiled.config['proxy-groups'].find((g) => g.name === '🇭🇰 HK');
  assert.equal(hkGroup['include-all'], true);
  assert.match(hkGroup.filter, /香港/);
  assert.equal('proxies' in hkGroup, false);

  const edited = compiled.text.replace(hkGroup.filter, 'HK|香港');
  const synced = syncSectionToConfig('clash', 'preview', edited, mh, [], {
    baselineText: compiled.text,
    mode: 'template',
  });
  assert.deepEqual(synced.errors, []);
  assert.equal(synced.exactMatch, true);
  assert.equal(synced.config.groups.find((g) => g.name === '🇭🇰 HK').filter, 'HK|香港');
});

test('full preview syncSectionToConfig updates form fields across clients while protecting remote nodes and omitted groups', () => {
  // Clash full preview with remote subscription: general + inbounds + groups + rules
  const mh = createPreset('clash', 'routing');
  const subs = [{ id: 's1', name: '机场A', url: 'https://example.com/sub' }];
  const mhBase = compile(mh, 'clash', { mode: 'full', remoteSubscriptions: subs });
  assert.deepEqual(mhBase.errors, []);
  const mhEdited = mhBase.text
    .replace('log-level: info', 'log-level: debug')
    .replace('mtu: 9000', 'mtu: 1400')
    .replace('tolerance: 80', 'tolerance: 120')
    .replace('RULE-SET,GeoSite-Bilibili,📺 Bilibili', 'RULE-SET,GeoSite-Bilibili,🟢 DIRECT')
    .replace('MATCH,🟣 Default', 'MATCH,DIRECT');
  const mhSynced = syncSectionToConfig('clash', 'preview', mhEdited, mh, subs, {
    baselineText: mhBase.text,
    mode: 'full',
  });
  assert.deepEqual(mhSynced.errors, []);
  assert.equal(mhSynced.exactMatch, true);
  assert.equal(mhSynced.config.logLevel, 'debug');
  assert.equal(mhSynced.config.inbound.mtu, 1400);
  assert.equal(mhSynced.config.groups.find((g) => g.name === '🟡 AUTO').tolerance, 120);
  assert.equal(mhSynced.config.rules.find((r) => r.name === 'GeoSite-Bilibili').policy, '🟢 DIRECT');
  assert.equal(mhSynced.config.final, 'DIRECT');
  assert.deepEqual(mhSynced.config.sectionOverrides, {});

  // sing-box Home Preview with uncached backend-fetched nodes and omitted regional groups
  const sb = createPreset('singbox', 'routing');
  const sbWithRemote = structuredClone(sb);
  sbWithRemote.nodes = [
    { type: 'vless', tag: 'Remote-HK-01', server: '203.0.113.1', server_port: 443, uuid: '00000000-0000-0000-0000-000000000001' },
  ];
  const sbBase = compile(sbWithRemote, 'singbox', { mode: 'full' });
  assert.deepEqual(sbBase.errors, []);
  const sbEdited = JSON.parse(sbBase.text);
  sbEdited.log.level = 'debug';
  sbEdited.outbounds.find((o) => o.tag === '🟡 AUTO').interval = '600s';
  const sbSynced = syncSectionToConfig('singbox', 'preview', JSON.stringify(sbEdited, null, 2), sb, [], {
    baselineText: sbBase.text,
    mode: 'full',
  });
  assert.deepEqual(sbSynced.errors, []);
  assert.equal(sbSynced.exactMatch, true);
  assert.equal(sbSynced.config.logLevel, 'debug');
  assert.equal(sbSynced.config.groups.find((g) => g.name === '🟡 AUTO').interval, 600);
  assert.equal(sbSynced.config.groups.some((g) => g.name === 'Remote-HK-01'), false);
  assert.equal(sbSynced.config.groups.some((g) => g.name === '🇯🇵 JP'), true);
  assert.deepEqual(sbSynced.config.sectionOverrides, {});

  // Loon shared [General] with custom unmapped key writes only general override, not duplicate dns override
  const loon = createPreset('loon', 'simple');
  const loonBase = compile(loon, 'loon', { mode: 'template' });
  const loonEdited = loonBase.text.replace('test-timeout = 3', 'test-timeout = 7\ncustom-flag = yes');
  const loonSynced = syncSectionToConfig('loon', 'preview', loonEdited, loon, [], {
    baselineText: loonBase.text,
    mode: 'template',
  });
  assert.deepEqual(loonSynced.errors, []);
  assert.equal(loonSynced.exactMatch, false);
  assert.equal(loonSynced.config.general.testTimeout, 7);
  assert.ok(loonSynced.config.sectionOverrides.general);
  assert.equal(loonSynced.config.sectionOverrides.dns, undefined);

  // Xray full preview edit syncs general and inbound fields
  const xr = createPreset('xray', 'routing');
  const xrBase = compile(xr, 'xray', { mode: 'full' });
  const xrEdited = JSON.parse(xrBase.text);
  xrEdited.log.loglevel = 'debug';
  xrEdited.inbounds.find((i) => i.tag === 'socks-in').port = 10888;
  const xrSynced = syncSectionToConfig('xray', 'preview', JSON.stringify(xrEdited, null, 2), xr, [], {
    baselineText: xrBase.text,
    mode: 'full',
  });
  assert.deepEqual(xrSynced.errors, []);
  assert.equal(xrSynced.exactMatch, true);
  assert.equal(xrSynced.config.logLevel, 'debug');
  assert.equal(xrSynced.config.inbound.socksPort, 10888);
});

test('inlineNodes toggle switches Clash, Loon, and Quantumult X between remote links and inline nodes', () => {
  const subs = [{ id: 'asia', name: 'Asia', url: 'https://example.com/asia' }];

  const mh = createPreset('clash', 'simple');
  mh.nodes = [{ name: 'HK-01', type: 'ss', server: '198.51.100.1', port: 443, cipher: 'aes-128-gcm', password: 'pw', _subIds: ['asia'] }];
  const mhRemote = compile(mh, 'clash', { mode: 'full', remoteSubscriptions: subs });
  assert.deepEqual(mhRemote.errors, []);
  assert.equal(mhRemote.config['proxy-providers'].Asia.url, subs[0].url);
  assert.deepEqual(mhRemote.config.proxies, []);

  mh.inlineNodes = true;
  const mhInline = compile(mh, 'clash', { mode: 'full', remoteSubscriptions: subs });
  assert.deepEqual(mhInline.errors, []);
  assert.equal(mhInline.config['proxy-providers'], undefined);
  assert.deepEqual(mhInline.config.proxies.map((p) => p.name), ['HK-01']);
  assert.ok(mhInline.config['proxy-groups'].find((g) => g.name === '🔵 SELECT').proxies.includes('HK-01'));
  const mhSynced = syncSectionToConfig('clash', 'preview', mhInline.text.replace('log-level: info', 'log-level: debug'), mh, subs, { baselineText: mhInline.text, mode: 'full' });
  assert.deepEqual(mhSynced.errors, []);
  assert.equal(mhSynced.exactMatch, true);
  assert.equal(mhSynced.config.logLevel, 'debug');
  assert.equal(mhSynced.config.inlineNodes, true);

  const loon = createPreset('loon', 'simple');
  loon.nodes = [{ name: 'HK-01', _native: 'HK-01 = shadowsocks,198.51.100.1,443,aes-128-gcm,"pw"', _subIds: ['asia'] }];
  loon.inlineNodes = true;
  const loonInline = compile(loon, 'loon', { mode: 'full', remoteSubscriptions: subs });
  assert.deepEqual(loonInline.errors, []);
  assert.doesNotMatch(loonInline.text, /\[Remote Proxy\]/);
  assert.match(loonInline.text, /\[Proxy\]\nHK-01 =/);
  assert.match(loonInline.text, /^🟣 Default = select, HK-01, PROXY/m);

  const qx = createPreset('quantumultx', 'simple');
  qx.nodes = [{ name: 'HK-01', _native: 'shadowsocks=198.51.100.1:443, method=aes-128-gcm, password=pw, tag=HK-01', _subIds: ['asia'] }];
  qx.inlineNodes = true;
  const qxInline = compile(qx, 'quantumultx', { mode: 'full', remoteSubscriptions: subs });
  assert.deepEqual(qxInline.errors, []);
  assert.doesNotMatch(qxInline.text, /\[server_remote\]/);
  assert.match(qxInline.text, /\[server_local\]\nshadowsocks=198\.51\.100\.1:443/);
  assert.doesNotMatch(qxInline.text, /resource-tag-regex/);
  assert.match(qxInline.text, /^static=🟣 Default, HK-01, proxy/m);
});

test('validateEditor, compileSection, and validateRuleSourceUrl run locally with allowlist and prototype guards', () => {
  const cases = [
    ['clash', 'fragment', 'dns:\n  enable: true', true],
    ['clash', 'fragment', 'dns: [', false],
    ['singbox', 'fragment', '{"dns":{"independent_cache":true}}', true],
    ['singbox', 'dns-rule', '[{"domain":["example.com"],"action":"reject"}]', true],
    ['singbox', 'preview', '{"dns": {}}', true],
    ['singbox', 'preview', '{"dns": [}', false],
    ['singbox', 'section-preview', '{"dns":{"servers":[]}}', true, 'dns'],
    ['singbox', 'section-preview', '{"route":{}}', false, 'dns'],
    ['quantumultx', 'fragment', '[Rewrite]\n^https://example.com/old 302', true],
    ['quantumultx', 'fragment', 'rewrite_local = invalid', false],
  ];
  for (const [client, scope, text, valid, section = ''] of cases) {
    const result = validateEditor({ client, scope, text, section });
    assert.equal(result.errors.length === 0, valid, client + ' ' + scope);
  }
  assert.throws(() => validateEditor({ client: '__proto__', scope: 'preview', text: '{}' }), /未知客户端/);
  assert.throws(() => compileSection({}, 'constructor', 'dns'), /未知客户端/);

  // Custom URLs (with query params, non-REPOS domains, and local HTTP) are allowed locally
  for (const okUrl of [
    'https://example.com/outside.list',
    'https://ddgksf2013.top/rule.list',
    'https://cdn.example.com/rules/ad?format=list&v=2',
    'http://192.168.1.2:8080/local-rules.list',
  ]) {
    assert.equal(validateRuleSourceUrl(okUrl), okUrl);
  }
  assert.equal(
    validateRuleSourceUrl('https://custom.example/rules.list?v=1', undefined, { publicMode: true }),
    'https://custom.example/rules.list?v=1',
  );

  const badUrls = [
    ['ftp://example.com/outside.list', /HTTP 或 HTTPS/],
    ['javascript:alert(1)', /HTTP 或 HTTPS/],
    ['https://user:pass@example.com/rule.list', /用户名或密码/],
    ['https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/%2e%2e/%2e%2e/attacker/repo/main/evil.list', /非法路径片段/],
    ['https://example.com/foo\\bar.list', /非法路径片段/],
    ['not-a-valid-url', /地址无效/],
  ];
  for (const [badUrl, pattern] of badUrls) {
    assert.throws(() => validateRuleSourceUrl(badUrl), pattern);
    const cfg = createPreset('quantumultx', 'simple');
    cfg.rules.push({ ...newRule(), type: 'ruleset', name: 'bad', policy: cfg.final, sources: [{ tag: 'bad', name: 'bad', path: 'bad.list', ext: 'list', url: badUrl }] });
    const compiled = compile(cfg, 'quantumultx', { mode: 'template' });
    assert.ok(compiled.errors.some((msg) => pattern.test(msg)), badUrl);
    assert.ok(compiled.errorDetails.every((detail) => detail.section === 'rules'), badUrl);
  }

  // publicMode strictly enforces HTTPS, default port 443, and public hosts
  for (const [pubBadUrl, pattern] of [
    ['http://custom.example/rules.list', /HTTPS/],
    ['https://custom.example:8443/rules.list', /443/],
    ['https://127.0.0.1/rules.list', /受限或内网/],
    ['https://localhost/rules.list', /受限或内网/],
  ]) {
    assert.throws(() => validateRuleSourceUrl(pubBadUrl, undefined, { publicMode: true }), pattern);
  }
});


test("formatNodeFile switches between remote subscription config and inline nodes per client", () => {
  const subs = [
    { id: "s1", name: "Feed A", url: "https://nodes.example/a" },
    { id: "s2", name: "Feed B", url: "https://nodes.example/b,v=1" },
  ];
  const mhManual = [{ name: "Manual-HK", type: "ss", server: "198.51.100.1", port: 443, cipher: "aes-128-gcm", password: "pw", _subIds: ["__manual__"] }];
  const mhCfg = createPreset("clash", "simple");

  // Clash remote mode: shows proxy-providers + manual proxies
  const mhRemote = formatNodeFile("clash", mhCfg, subs, { manualNodes: mhManual });
  assert.equal(mhRemote.mode, "remote");
  assert.equal(mhRemote.remoteCount, 2);
  assert.equal(mhRemote.localCount, 1);
  const mhRemoteDoc = YAML.parse(mhRemote.text);
  assert.equal(mhRemoteDoc.proxies[0].name, "Manual-HK");
  assert.equal(mhRemoteDoc["proxy-providers"]["Feed A"].url, "https://nodes.example/a");
  assert.equal(mhRemoteDoc["proxy-providers"]["Feed B"].url, "https://nodes.example/b%2Cv=1");

  // Single-subscription remote view omits manual nodes and scopes to index
  const mhSingleRemote = formatNodeFile("clash", mhCfg, subs, { index: 1, manualNodes: mhManual });
  assert.equal(mhSingleRemote.mode, "remote");
  assert.equal(mhSingleRemote.remoteCount, 1);
  assert.equal(mhSingleRemote.localCount, 0);
  const mhSingleDoc = YAML.parse(mhSingleRemote.text);
  assert.equal(mhSingleDoc.proxies, undefined);
  assert.deepEqual(Object.keys(mhSingleDoc["proxy-providers"]), ["Feed B"]);

  // Clash inline mode: shows proxies only
  mhCfg.inlineNodes = true;
  const mhInline = formatNodeFile("clash", mhCfg, subs, { nodes: mhManual });
  assert.equal(mhInline.mode, "inline");
  assert.equal(mhInline.localCount, 1);
  assert.equal(YAML.parse(mhInline.text)["proxy-providers"], undefined);
  assert.equal(YAML.parse(mhInline.text).proxies[0].name, "Manual-HK");

  // Loon & Quantumult X remote vs inline
  const loonManual = [{ name: "Manual-Loon", _native: "Manual-Loon = Shadowsocks,198.51.100.1,443,aes-128-gcm,\"pw\"" }];
  const loonCfg = createPreset("loon", "simple");
  const loonRemote = formatNodeFile("loon", loonCfg, subs, { manualNodes: loonManual });
  assert.equal(loonRemote.mode, "remote");
  assert.match(loonRemote.text, /^\[Proxy\]/m);
  assert.match(loonRemote.text, /^\[Remote Proxy\]/m);
  assert.match(loonRemote.text, /Feed A = https:\/\/nodes\.example\/a, enabled=true/);
  loonCfg.inlineNodes = true;
  const loonInline = formatNodeFile("loon", loonCfg, subs, { nodes: loonManual });
  assert.equal(loonInline.mode, "inline");
  assert.match(loonInline.text, /^\[Proxy\]/);
  assert.doesNotMatch(loonInline.text, /\[Remote Proxy\]/);

  const qxManual = [{ name: "Manual-QX", _native: "shadowsocks=198.51.100.1:443, method=aes-128-gcm, password=pw, tag=Manual-QX" }];
  const qxCfg = createPreset("quantumultx", "simple");
  const qxRemote = formatNodeFile("quantumultx", qxCfg, subs, { manualNodes: qxManual });
  assert.equal(qxRemote.mode, "remote");
  assert.match(qxRemote.text, /^\[server_local\]/m);
  assert.match(qxRemote.text, /^\[server_remote\]/m);
  assert.match(qxRemote.text, /https:\/\/nodes\.example\/a, tag=Feed A, enabled=true/);

  // sing-box is always inline
  const sbCfg = createPreset("singbox", "simple");
  const sbInline = formatNodeFile("singbox", sbCfg, subs, { nodes: [{ tag: "SB-1", type: "shadowsocks", server: "198.51.100.1", server_port: 443 }] });
  assert.equal(sbInline.mode, "inline");
  assert.equal(JSON.parse(sbInline.text).outbounds[0].tag, "SB-1");
});

test("validatePublishedArtifact enforces strict syntax, client keys, sing-box 1.15 invariants, and ruleset URL security policy", () => {
  assert.throws(() => validatePublishedArtifact("clash", "<html>phishing</html>"), /YAML 对象/);
  assert.throws(() => validatePublishedArtifact("singbox", "// comment\n{\"outbounds\":[]}"), /严格 JSON/);
  assert.throws(() => validatePublishedArtifact("loon", "<html>phishing</html>"), /\[section\]/);
  // Custom HTTPS ruleset URLs are allowed across all clients
  assert.ok(
    validatePublishedArtifact("clash", YAML.stringify({
      mode: "rule",
      "rule-providers": { custom: { type: "http", url: "https://custom.example/rules.mrs" } },
    })).text,
  );
  assert.ok(
    validatePublishedArtifact("singbox", JSON.stringify({
      route: { rule_set: [{ tag: "custom", type: "remote", url: "https://custom.example/x.srs" }] },
    })).text,
  );
  assert.ok(
    validatePublishedArtifact("loon", "[Remote Rule]\nhttps://custom.example/x.list, policy=DIRECT, tag=X, enabled=true\n").text,
  );
  assert.ok(
    validatePublishedArtifact("quantumultx", "[filter_remote]\nhttps://custom.example/x.list, tag=X, force-policy=direct, enabled=true\n").text,
  );
  assert.ok(
    validatePublishedArtifact("shadowrocket", "[Rule]\nRULE-SET,https://custom.example/x.list,DIRECT\n").text,
  );

  // Non-HTTP(S), traversal, credentials, and publicMode private/HTTP ruleset URLs remain strictly rejected
  assert.throws(
    () => validatePublishedArtifact("clash", YAML.stringify({
      mode: "rule",
      "rule-providers": { evil: { type: "http", url: "ftp://evil.example/rules.mrs" } },
    })),
    /HTTP 或 HTTPS/,
  );
  assert.throws(
    () => validatePublishedArtifact("clash", YAML.stringify({
      mode: "rule",
      "rule-providers": { evil: { type: "http", url: "https://127.0.0.1/rules.mrs" } },
    }), { publicMode: true }),
    /受限或内网/,
  );
  assert.throws(
    () => validatePublishedArtifact("clash", YAML.stringify({
      mode: "rule",
      "proxy-providers": { bad: { type: "http", url: "javascript:alert(1)" } },
    })),
    /HTTP 或 HTTPS/,
  );
  assert.throws(
    () => validatePublishedArtifact("singbox", JSON.stringify({
      inbounds: [{ type: "tun", stack: "mixed" }],
      outbounds: [{ type: "direct", tag: "DIRECT" }],
    })),
    /stack/,
  );
  assert.throws(
    () => validatePublishedArtifact("singbox", JSON.stringify({
      outbounds: [{ type: "block", tag: "REJECT" }],
    })),
    /已移除 block/,
  );
  assert.throws(
    () => validatePublishedArtifact("singbox", JSON.stringify({
      route: { rule_set: [{ tag: "evil", type: "remote", url: "https://evil.example/a/%2e%2e/x.srs" }] },
    })),
    /非法路径片段/,
  );
  assert.throws(
    () => validatePublishedArtifact("loon", "[Remote Rule]\nhttp://evil.example/x.list, policy=DIRECT, tag=X, enabled=true\n", { publicMode: true }),
    /HTTPS/,
  );
  assert.throws(
    () => validatePublishedArtifact("quantumultx", "[filter_remote]\nhttps://user:pass@evil.example/x.list, tag=X, force-policy=direct, enabled=true\n"),
    /用户名或密码/,
  );
  assert.throws(
    () => validatePublishedArtifact("shadowrocket", "[Rule]\nRULE-SET,https://127.0.0.1/x.list,DIRECT\n", { publicMode: true }),
    /受限或内网/,
  );
  const valid = validatePublishedArtifact("clash", "mode: rule\nproxies: []");
  assert.equal(valid.extension, "yaml");
  assert.equal(valid.text, "mode: rule\nproxies: []\n");
});

test("Clash, Loon, and Quantumult X compile and round-trip structured remoteProviders with secret redaction", () => {
  const remoteSubscriptions = [
    { id: "sub-a", name: "Alpha", url: "https://nodes.example/alpha" },
    { id: "sub-b", name: "Beta", url: "https://nodes.example/beta" },
  ];

  // Clash: full structured provider options + disabled provider comment + section-sync + formatNodeFile
  const clash = createPreset("clash", "simple");
  clash.remoteProviders = {
    "sub-a": {
      interval: 7200,
      proxy: "DIRECT",
      path: "./proxy_providers/alpha.yaml",
      sizeLimit: 1048576,
      filter: "HK|JP",
      excludeFilter: "Expire",
      excludeType: "http|ss",
      userAgent: "clash.meta",
      headers: "Accept: */*\nAuthorization: Bearer top-secret\nCookie: sid=xyz",
      healthCheckUrl: "https://cp.cloudflare.com/generate_204",
      healthCheckInterval: 600,
      healthCheckTimeout: 3000,
      healthCheckLazy: false,
      healthCheckExpectedStatus: "204",
      overridePrefix: "[A] ",
      overrideSuffix: " [VIP]",
      overrideUdp: "true",
      overrideTfo: "false",
      overrideMptcp: "true",
      overrideSkipCertVerify: "false",
      overrideUdpOverTcp: "true",
      overrideDialerProxy: "DIRECT",
      overrideInterfaceName: "eth0",
      overrideRoutingMark: 255,
    },
    "sub-b": {
      enabled: false,
      interval: 1800,
    },
  };
  const mRes = compile(clash, "clash", { mode: "full", remoteSubscriptions });
  assert.deepEqual(mRes.errors, []);
  const mDoc = YAML.parse(mRes.text);
  assert.ok(mDoc["proxy-providers"].Alpha);
  assert.equal(mDoc["proxy-providers"].Beta, undefined);
  assert.match(mRes.text, /#\s*Beta:/);
  const alpha = mDoc["proxy-providers"].Alpha;
  assert.equal(alpha.interval, 7200);
  assert.equal(alpha.proxy, "DIRECT");
  assert.equal(alpha.path, "./proxy_providers/alpha.yaml");
  assert.equal(alpha["size-limit"], 1048576);
  assert.equal(alpha.filter, "HK|JP");
  assert.equal(alpha["exclude-filter"], "Expire");
  assert.equal(alpha["exclude-type"], "http|ss");
  assert.deepEqual(alpha.header["User-Agent"], ["clash.meta"]);
  assert.deepEqual(alpha.header.Accept, ["*/*"]);
  assert.deepEqual(alpha["health-check"], {
    enable: true,
    url: "https://cp.cloudflare.com/generate_204",
    interval: 600,
    timeout: 3000,
    lazy: false,
    "expected-status": "204",
  });
  assert.deepEqual(alpha.override, {
    "additional-prefix": "[A] ",
    "additional-suffix": " [VIP]",
    udp: true,
    tfo: false,
    mptcp: true,
    "skip-cert-verify": false,
    "udp-over-tcp": true,
    "dialer-proxy": "DIRECT",
    "interface-name": "eth0",
    "routing-mark": 255,
  });
  assert.deepEqual(mDoc["proxy-groups"][1].use, ["Alpha"]);

  // formatNodeFile reflects customized Clash provider and omits disabled provider
  const mNodeFile = formatNodeFile("clash", clash, remoteSubscriptions);
  assert.equal(mNodeFile.mode, "remote");
  assert.equal(mNodeFile.remoteCount, 1);
  assert.match(mNodeFile.text, /interval: 7200/);
  assert.doesNotMatch(mNodeFile.text, /Beta:/);

  // section-sync round-trip for Clash groups + proxy-providers
  const mSection = compileSection(clash, "clash", "groups", { remoteSubscriptions });
  const mSynced = syncSectionToConfig("clash", "groups", mSection.text, clash, remoteSubscriptions, { mode: "full" });
  assert.deepEqual(mSynced.errors, []);
  assert.equal(mSynced.exactMatch, true);
  assert.equal(mSynced.config.remoteProviders["sub-a"].interval, 7200);
  assert.equal(mSynced.config.remoteProviders["sub-a"].overrideUdp, "true");
  assert.equal(mSynced.config.remoteProviders["sub-a"].healthCheckLazy, false);
  assert.equal(mSynced.config.remoteProviders["sub-b"].enabled, false);

  // stripSecrets redacts sensitive headers while keeping safe non-sensitive provider params
  const proj = newProject();
  proj.clients.clash = clash;
  const stripped = stripSecrets(proj);
  assert.equal(stripped.clients.clash.remoteProviders["sub-a"].interval, 7200);
  assert.equal(stripped.clients.clash.remoteProviders["sub-a"].userAgent, "clash.meta");
  assert.equal(stripped.clients.clash.remoteProviders["sub-a"].headers, "Accept: */*");

  // Loon [Remote Proxy] visual options + section-sync + formatNodeFile
  const loon = createPreset("loon", "simple");
  loon.remoteProviders = {
    "sub-a": {
      udp: "true",
      fastOpen: "false",
      vmessAead: "true",
      blockQuic: "true",
      parserEnabled: "true",
      imgUrl: "https://example.com/icon.png?v=1",
      extraParams: "skip-cert-verify=true",
    },
    "sub-b": { enabled: false },
  };
  const lRes = compile(loon, "loon", { mode: "full", remoteSubscriptions });
  assert.deepEqual(lRes.errors, []);
  const lIni = parseIni(lRes.text);
  assert.equal(
    lIni["Remote Proxy"][0],
    "Alpha = https://nodes.example/alpha, udp=true, fast-open=false, vmess-aead=true, block-quic=true, parser-enabled=true, img-url=https://example.com/icon.png?v=1, skip-cert-verify=true, enabled=true",
  );
  assert.equal(lIni["Remote Proxy"][1], "Beta = https://nodes.example/beta, enabled=false");
  const lSec = compileSection(loon, "loon", "groups", { remoteSubscriptions });
  const lSynced = syncSectionToConfig("loon", "groups", lSec.text, loon, remoteSubscriptions, { mode: "full" });
  assert.deepEqual(lSynced.errors, []);
  assert.equal(lSynced.exactMatch, true);
  assert.equal(lSynced.config.remoteProviders["sub-a"].parserEnabled, "true");
  assert.equal(lSynced.config.remoteProviders["sub-a"].extraParams, "skip-cert-verify=true");
  assert.equal(lSynced.config.remoteProviders["sub-b"].enabled, false);

  // Quantumult X [server_remote] visual options + section-sync
  const qx = createPreset("quantumultx", "simple");
  qx.remoteProviders = {
    "sub-a": {
      updateInterval: 86400,
      optParser: "true",
      imgUrl: "https://example.com/qx.png",
      viaInterface: "%TUN%",
      udpRelay: "true",
      fastOpen: "false",
      serverTagRegex: "HK,JP",
      extraParams: "insert=false",
    },
    "sub-b": { enabled: false },
  };
  const qRes = compile(qx, "quantumultx", { mode: "full", remoteSubscriptions });
  assert.deepEqual(qRes.errors, []);
  const qIni = parseIni(qRes.text);
  assert.equal(
    qIni.server_remote[0],
    "https://nodes.example/alpha, tag=Alpha, update-interval=86400, opt-parser=true, img-url=https://example.com/qx.png, via-interface=%TUN%, udp-relay=true, fast-open=false, server-tag-regex=HK\\x2CJP, insert=false, enabled=true",
  );
  assert.equal(qIni.server_remote[1], "https://nodes.example/beta, tag=Beta, enabled=false");
  const qSec = compileSection(qx, "quantumultx", "groups", { remoteSubscriptions });
  const qSynced = syncSectionToConfig("quantumultx", "groups", qSec.text, qx, remoteSubscriptions, { mode: "full" });
  assert.deepEqual(qSynced.errors, []);
  assert.equal(qSynced.exactMatch, true);
  assert.equal(qSynced.config.remoteProviders["sub-a"].updateInterval, 86400);
  assert.equal(qSynced.config.remoteProviders["sub-a"].serverTagRegex, "HK,JP");
  assert.equal(qSynced.config.remoteProviders["sub-b"].enabled, false);

  // Validation catches malformed regex / headers / extraParams
  const badClash = createPreset("clash", "simple");
  badClash.remoteProviders = { "sub-a": { filter: "[invalid", headers: "MalformedHeader" } };
  const badRes = compile(badClash, "clash", { mode: "template" });
  assert.ok(badRes.errors.length >= 2);
  assert.ok(badRes.errorDetails.every((d) => d.section === "groups"));
});

test("Shadowrocket excludeSubscriptionNodes embeds only manual nodes, keeps policy-regex-filter, and round-trips", () => {
  const sr = createPreset("shadowrocket", "routing");
  sr.excludeSubscriptionNodes = true;
  sr.nodes = [
    {
      name: "Manual-VPS",
      _subIds: [SUBSCRIPTION_MANUAL_ID],
      _native: "Manual-VPS = ss, 198.51.100.1, 443, encrypt-method=aes-128-gcm, password=pw",
    },
    {
      name: "Sub-HK-01",
      _subIds: ["sub-asia"],
      _native: "Sub-HK-01 = ss, 198.51.100.2, 443, encrypt-method=aes-128-gcm, password=pw",
    },
  ];
  const full = compile(sr, "shadowrocket", { mode: "full" });
  assert.deepEqual(full.errors, []);
  assert.deepEqual(full.warnings, []);
  const ini = parseIni(full.text);
  // Only manual node embedded in [Proxy], subscription node excluded
  assert.equal(ini.Proxy.length, 1);
  assert.match(ini.Proxy[0], /^Manual-VPS = ss,/);
  assert.doesNotMatch(full.text, /Sub-HK-01/);
  // Region groups with omitWhenEmpty are preserved with policy-regex-filter for client subscriptions
  const hkLine = ini["Proxy Group"].find((line) => line.startsWith("🇭🇰 HK ="));
  assert.ok(hkLine);
  assert.match(hkLine, /policy-regex-filter=/);
  const autoLine = ini["Proxy Group"].find((line) => line.startsWith("🟡 AUTO ="));
  assert.ok(autoLine);
  assert.match(autoLine, /Manual-VPS/);
  assert.match(autoLine, /policy-regex-filter=/);

  // Zero manual nodes also compiles cleanly with zero errors/warnings
  const emptySr = createPreset("shadowrocket", "routing");
  emptySr.excludeSubscriptionNodes = true;
  const emptyRes = compile(emptySr, "shadowrocket", { mode: "full" });
  assert.deepEqual(emptyRes.errors, []);
  assert.deepEqual(emptyRes.warnings, []);
  assert.ok(parseIni(emptyRes.text)["Proxy Group"].some((line) => line.startsWith("🇭🇰 HK =")));

  // Manual-only group does NOT emit policy-regex-filter
  const manualOnlySr = createPreset("shadowrocket", "simple");
  manualOnlySr.excludeSubscriptionNodes = true;
  manualOnlySr.nodes = sr.nodes;
  manualOnlySr.groups[0].includeSubscriptions = [SUBSCRIPTION_MANUAL_ID];
  manualOnlySr.groups[0].filter = "Manual";
  const manualRes = compile(manualOnlySr, "shadowrocket", { mode: "full" });
  assert.deepEqual(manualRes.errors, []);
  assert.doesNotMatch(parseIni(manualRes.text)["Proxy Group"][0], /policy-regex-filter=/);
  assert.match(parseIni(manualRes.text)["Proxy Group"][0], /Manual-VPS/);

  // formatNodeFile returns manual-only [Proxy]
  const nodeFile = formatNodeFile("shadowrocket", sr, [{ id: "sub-asia", name: "Asia", url: "https://nodes.example/a" }], {
    nodes: sr.nodes,
  });
  assert.equal(nodeFile.mode, "manual");
  assert.equal(nodeFile.localCount, 1);
  assert.match(nodeFile.text, /Manual-VPS/);
  assert.doesNotMatch(nodeFile.text, /Sub-HK-01/);

  // section-sync round-trip
  const sec = compileSection(sr, "shadowrocket", "groups");
  const synced = syncSectionToConfig("shadowrocket", "groups", sec.text, sr);
  assert.deepEqual(synced.errors, []);
  assert.equal(synced.exactMatch, true);

  // validateProject enforces client boundaries & strips prototype keys
  const proj = newProject();
  proj.clients.shadowrocket.excludeSubscriptionNodes = true;
  proj.clients.singbox.excludeSubscriptionNodes = true;
  proj.clients.clash.remoteProviders = {
    "sub-a": { interval: 7200 },
    __proto__: { polluted: true },
  };
  proj.clients.singbox.remoteProviders = { "sub-a": { interval: 7200 } };
  const clean = validateProject(proj);
  assert.equal(clean.clients.shadowrocket.excludeSubscriptionNodes, true);
  assert.equal(clean.clients.singbox.excludeSubscriptionNodes, undefined);

  // Explicit false survives validateProject, while omitted defaults to true for shadowrocket
  proj.clients.shadowrocket.excludeSubscriptionNodes = false;
  assert.equal(validateProject(proj).clients.shadowrocket.excludeSubscriptionNodes, false);
  delete proj.clients.shadowrocket.excludeSubscriptionNodes;
  assert.equal(validateProject(proj).clients.shadowrocket.excludeSubscriptionNodes, true);
  assert.equal(clean.clients.clash.remoteProviders["sub-a"].interval, 7200);
  assert.equal(Object.hasOwn(clean.clients.clash.remoteProviders, "__proto__"), false);
  assert.equal(clean.clients.singbox.remoteProviders, undefined);
});


test("sing-box P0 fixes: port ranges, ssh user, serverless outbounds, custom tag, DNS cache gating, fallback preset, cross-client rule types", () => {
  const sb = defaultClient("singbox");
  sb.templateId = "custom";
  sb.rules = [
    { ...newRule(), name: "mixed-ports", type: "port", values: "80\n443\n8000-8080", policy: "DIRECT" },
    { ...newRule(), name: "range-only", type: "port", values: "1000-2000", policy: "PROXY" },
  ];
  sb.dns.rules = [
    { id: "dr-port", type: "port", values: "53\n5300-5399", action: "route", server: "dns-local", disableCache: true, rewriteTtl: 60 },
    { id: "dr-rej", type: "domain", values: "ads.example", action: "reject", disableCache: true, disableOptimisticCache: true, rewriteTtl: 30, clientSubnet: "1.1.1.0/24" },
    { id: "dr-pre", type: "domain", values: "pre.example", action: "predefined", rcode: "NOERROR", answer: "pre.example. 60 IN A 127.0.0.1", disableCache: true, rewriteTtl: 10 },
    { id: "dr-opt", type: "domain", values: "opt.example", action: "route-options", disableCache: true, disableOptimisticCache: true, rewriteTtl: 120, clientSubnet: "2.2.2.0/24" },
    { id: "dr-eval", type: "domain", values: "eval.example", action: "evaluate", server: "dns-local", disableCache: true },
    { id: "dr-resp", type: "domain", values: "resp.example", action: "respond", disableCache: true },
  ];
  sb.groups.push(
    { id: "g-ssh", name: "ssh-jump", type: "ssh", server: "198.51.100.10", serverPort: 22, username: "ops", detour: "DIRECT", values: JSON.stringify({ bind_interface: "eth0", routing_mark: 42 }) },
    { id: "g-tor", name: "tor-out", type: "tor", server: "should-not-emit", serverPort: 9050, values: JSON.stringify({ server: "still-blocked", server_port: 9051, executable_path: "/usr/bin/tor" }) },
    { id: "g-br", name: "bridge-out", type: "bridge", server: "bad", serverPort: 1234 },
    { id: "g-tc", name: "tailcat-out", type: "tailcat", server: "bad", serverPort: 1234 },
    { id: "g-custom", name: "custom-named", type: "custom", values: JSON.stringify({ type: "socks", server: "127.0.0.1", server_port: 1080 }) },
  );
  const compiled = compile(sb, "singbox", { mode: "template" });
  assert.deepEqual(compiled.errors, []);

  const routeMixed = compiled.config.route.rules[0];
  assert.deepEqual(routeMixed.port, [80, 443]);
  assert.deepEqual(routeMixed.port_range, ["8000:8080"]);
  const routeRangeOnly = compiled.config.route.rules[1];
  assert.equal("port" in routeRangeOnly, false);
  assert.deepEqual(routeRangeOnly.port_range, ["1000:2000"]);

  const dnsPort = compiled.config.dns.rules[0];
  assert.deepEqual(dnsPort.port, [53]);
  assert.deepEqual(dnsPort.port_range, ["5300:5399"]);
  assert.equal(dnsPort.disable_cache, true);
  assert.equal(dnsPort.rewrite_ttl, 60);

  for (const idx of [1, 2, 5]) {
    const r = compiled.config.dns.rules[idx];
    assert.equal("disable_cache" in r, false);
    assert.equal("disable_optimistic_cache" in r, false);
    assert.equal("rewrite_ttl" in r, false);
    assert.equal("client_subnet" in r, false);
  }
  assert.equal(compiled.config.dns.rules[3].disable_cache, true);
  assert.equal(compiled.config.dns.rules[3].disable_optimistic_cache, true);
  assert.equal(compiled.config.dns.rules[3].rewrite_ttl, 120);
  assert.equal(compiled.config.dns.rules[3].client_subnet, "2.2.2.0/24");
  assert.equal(compiled.config.dns.rules[4].action, "evaluate");
  assert.equal(compiled.config.dns.rules[4].server, "dns-local");
  assert.equal(compiled.config.dns.rules[4].disable_cache, true);

  const dnsExt = extractConfigSection(compiled, "singbox", "dns");
  const dnsSync = syncSectionToConfig("singbox", "dns", dnsExt.text, sb);
  assert.deepEqual(dnsSync.errors, []);
  assert.equal(dnsSync.exactMatch, true);
  assert.equal(dnsSync.config.dns.rules[0].type, "port");
  assert.equal(dnsSync.config.dns.rules[0].values, "53\n5300-5399");
  assert.equal(dnsSync.config.dns.rules[4].action, "evaluate");
  assert.equal(dnsSync.config.dns.rules[5].action, "respond");

  const sshOut = compiled.config.outbounds.find((o) => o.tag === "ssh-jump");
  assert.equal(sshOut.user, "ops");
  assert.equal("username" in sshOut, false);
  assert.equal(sshOut.bind_interface, "eth0");
  assert.equal(sshOut.routing_mark, 42);
  assert.equal(sshOut.detour, "DIRECT");

  for (const tag of ["tor-out", "bridge-out", "tailcat-out"]) {
    const out = compiled.config.outbounds.find((o) => o.tag === tag);
    assert.ok(out, "missing " + tag);
    assert.equal("server" in out, false, tag + " must not emit server");
    assert.equal("server_port" in out, false, tag + " must not emit server_port");
  }
  assert.equal(compiled.config.outbounds.find((o) => o.tag === "tor-out").executable_path, "/usr/bin/tor");

  const customOut = compiled.config.outbounds.find((o) => o.tag === "custom-named");
  assert.equal(customOut?.type, "socks");

  const grpExt = extractConfigSection(compiled, "singbox", "groups");
  const grpSync = syncSectionToConfig("singbox", "groups", grpExt.text, sb);
  assert.deepEqual(grpSync.errors, []);
  assert.equal(grpSync.exactMatch, true);
  const syncedSsh = grpSync.config.groups.find((g) => g.name === "ssh-jump");
  assert.equal(syncedSsh.username, "ops");
  assert.equal(syncedSsh.detour, "DIRECT");
  assert.equal(syncedSsh.bindInterface, undefined);
  const sshExtra = JSON.parse(syncedSsh.values);
  assert.equal(sshExtra.bind_interface, "eth0");
  assert.equal(sshExtra.routing_mark, 42);
  assert.equal("user" in sshExtra, false);

  const badDnsPort = structuredClone(sb);
  badDnsPort.dns.rules = [{ id: "bad", type: "port", values: "8080-80", action: "route", server: "dns-local" }];
  const badDnsRes = compile(badDnsPort, "singbox", { mode: "template" });
  assert.ok(badDnsRes.errorDetails.some((d) => d.section === "dns" && d.message.includes("端口")));

  const sbFallback = defaultRoutingPreset("singbox");
  assert.equal(sbFallback.rules.some((r) => r.type === "geoip"), false);
  assert.deepEqual(compile(sbFallback, "singbox", { mode: "template" }).errors, []);

  const sbGeoip = defaultClient("singbox");
  sbGeoip.rules = [{ ...newRule(), name: "legacy-geoip", type: "geoip", values: "CN", policy: "DIRECT" }];
  const sbGeoipRes = compile(sbGeoip, "singbox", { mode: "template" });
  assert.ok(sbGeoipRes.errorDetails.some((d) => d.section === "rules" && d.message.includes("geoip")));

  const loonProc = defaultClient("loon");
  loonProc.rules = [{ ...newRule(), name: "proc", type: "process_name", values: "curl", policy: "DIRECT" }];
  const loonProcRes = compile(loonProc, "loon", { mode: "template" });
  assert.ok(loonProcRes.errorDetails.some((d) => d.section === "rules" && d.message.includes("process_name")));

  const xrayRs = defaultClient("xray");
  xrayRs.rules = [{ ...newRule(), name: "rs", type: "ruleset", sources: [], policy: "DIRECT" }];
  const xrayRsRes = compile(xrayRs, "xray", { mode: "template" });
  assert.ok(xrayRsRes.errorDetails.some((d) => d.section === "rules" && d.message.includes("ruleset")));
});

test("sing-box P1 fixes: non-TUN inbounds, route-options, serverless/local DNS, urltest duration string", () => {
  const sb = defaultClient("singbox");
  sb.templateId = "custom";
  sb.inbounds = [
    { id: "i1", type: "direct", enabled: true, tag: "d-in", listen: "127.0.0.1", port: 5353, network: "tcp,udp", tcpFastOpen: true, tcpMultiPath: true, udpFragment: true },
    { id: "i2", type: "redirect", enabled: true, tag: "r-in", listen: "127.0.0.1", port: 7892, tcpFastOpen: true, tcpMultiPath: true, udpFragment: true },
    { id: "i3", type: "tproxy", enabled: true, tag: "t-in", listen: "::", port: 7893, network: "tcp", tcpFastOpen: true, tcpMultiPath: true, udpFragment: true },
  ];
  sb.rules = [
    {
      ...newRule(),
      name: "opts",
      type: "domain_suffix",
      values: "example.org",
      action: "route-options",
      overrideAddress: "198.51.100.5",
      overridePort: "8443",
      networkStrategy: "prefer_ipv4",
      fallbackDelay: "300ms",
      udpTimeout: "5m",
    },
  ];
  sb.dns.servers = [
    { id: "d1", tag: "dns-local", type: "local", detour: "DIRECT", resolver: "dns-mdns" },
    { id: "d2", tag: "dns-mdns", type: "mdns", interfaceName: "en0" },
    { id: "d3", tag: "dns-res", type: "resolved" },
    { id: "d4", tag: "dns-ts", type: "tailscale" },
    { id: "d5", tag: "dns-oc", type: "openconnect" },
    { id: "d6", tag: "dns-ovpn", type: "openvpn" },
  ];
  sb.dns.final = "dns-local";
  sb.groups.push({
    id: "g-auto",
    name: "AUTO",
    type: "url-test",
    includeSubscriptions: [],
    members: ["DIRECT"],
    url: "https://www.gstatic.com/generate_204",
    interval: "5m",
  });

  const compiled = compile(sb, "singbox", { mode: "template" });
  assert.deepEqual(compiled.errors, []);

  const dIn = compiled.config.inbounds.find((x) => x.tag === "d-in");
  assert.equal("network" in dIn, false);
  assert.equal(dIn.tcp_fast_open, true);
  assert.equal(dIn.tcp_multi_path, true);
  assert.equal(dIn.udp_fragment, true);
  const rIn = compiled.config.inbounds.find((x) => x.tag === "r-in");
  assert.equal(rIn.tcp_fast_open, true);
  assert.equal(rIn.tcp_multi_path, true);
  assert.equal(rIn.udp_fragment, true);
  const tIn = compiled.config.inbounds.find((x) => x.tag === "t-in");
  assert.equal(tIn.network, "tcp");
  assert.equal(tIn.tcp_multi_path, true);
  assert.equal(tIn.udp_fragment, true);

  const inbSync = syncSectionToConfig(
    "singbox",
    "inbounds",
    JSON.stringify({
      inbounds: [
        { type: "direct", tag: "d-in", listen: "127.0.0.1", listen_port: 5353, network: ["tcp", "udp"] },
        { type: "tproxy", tag: "t-in", listen: "::", listen_port: 7893, network: ["udp", "tcp"] },
      ],
    }),
    sb,
  );
  assert.deepEqual(inbSync.errors, []);
  assert.equal(inbSync.config.inbounds[0].network, "");
  assert.equal(inbSync.config.inbounds[1].network, "");

  const ro = compiled.config.route.rules[0];
  assert.equal(ro.action, "route-options");
  assert.equal(ro.override_address, "198.51.100.5");
  assert.equal(ro.override_port, 8443);
  assert.equal(ro.network_strategy, "prefer_ipv4");
  assert.equal(ro.fallback_delay, "300ms");
  assert.equal(ro.udp_timeout, "5m");

  const localSrv = compiled.config.dns.servers.find((s) => s.tag === "dns-local");
  assert.equal(localSrv.detour, "DIRECT");
  assert.equal(localSrv.domain_resolver, "dns-mdns");
  for (const tag of ["dns-mdns", "dns-res", "dns-ts", "dns-oc", "dns-ovpn"]) {
    const srv = compiled.config.dns.servers.find((s) => s.tag === tag);
    assert.ok(srv, "missing " + tag);
    assert.equal("server" in srv, false);
  }
  assert.equal(compiled.config.dns.servers.find((s) => s.tag === "dns-mdns").interface, "en0");

  const grpText = extractConfigSection(compiled, "singbox", "groups").text;
  const grpSynced = syncSectionToConfig("singbox", "groups", grpText, sb);
  assert.deepEqual(grpSynced.errors, []);
  assert.equal(grpSynced.exactMatch, true);
  assert.equal(grpSynced.config.groups.find((g) => g.name === "AUTO").interval, "5m");
});

test("Xray balancers section ownership, Clash/iOS/Xray section-sync fixes", () => {
  const xr = createPreset("xray", "simple");
  xr.nodes = [{ tag: "NodeA", protocol: "socks" }];
  xr.balancers = [{ id: "b1", tag: "bal-a", selector: "Node", strategy: "roundRobin", fallbackTag: "DIRECT" }];
  const xrCompiled = compile(xr, "xray", { mode: "full" });
  assert.deepEqual(xrCompiled.errors, []);
  const xrGroups = extractConfigSection(xrCompiled, "xray", "groups");
  const xrRules = extractConfigSection(xrCompiled, "xray", "rules");
  assert.ok(Array.isArray(xrGroups.config.routing?.balancers));
  assert.equal(xrGroups.config.routing.balancers[0].tag, "bal-a");
  assert.equal("balancers" in (xrRules.config.routing || {}), false);

  const editedGroups = structuredClone(xrGroups.config);
  editedGroups.routing.balancers[0].strategy.type = "leastPing";
  const xrGroupsSync = syncSectionToConfig("xray", "groups", JSON.stringify(editedGroups, null, 2), xr);
  assert.deepEqual(xrGroupsSync.errors, []);
  assert.equal(xrGroupsSync.exactMatch, true);
  assert.equal(xrGroupsSync.config.balancers[0].strategy, "leastPing");

  const xrRulesSync = syncSectionToConfig("xray", "rules", xrRules.text, xr);
  assert.deepEqual(xrRulesSync.errors, []);
  assert.equal(xrRulesSync.exactMatch, true);
  assert.equal(xrRulesSync.config.balancers.length, 1);

  const xrDnsSync = syncSectionToConfig(
    "xray",
    "dns",
    JSON.stringify({
      dns: { servers: ["1.1.1.1", null, 42, ["bad"], { address: "8.8.8.8" }] },
      fakedns: [{ ipPool: "fc00::/18", poolSize: 32768 }],
    }),
    xr,
  );
  assert.deepEqual(xrDnsSync.errors, []);
  assert.equal(xrDnsSync.config.dns.fakeDnsEnabled, true);
  assert.equal(xrDnsSync.config.dns.fakeDnsPool4, "");
  assert.equal(xrDnsSync.config.dns.fakeDnsPool6, "fc00::/18");
  assert.equal(xrDnsSync.config.dns.fakeDnsSize6, 32768);
  assert.deepEqual(
    xrDnsSync.config.dns.servers.map((s) => s.address),
    ["1.1.1.1", "8.8.8.8"],
  );

  const cl = defaultClient("clash");
  cl.final = "LB";
  const clGrpSync = syncSectionToConfig(
    "clash",
    "groups",
    YAML.stringify({
      proxies: [],
      "proxy-groups": [
        { name: "LB", type: "load-balance", proxies: ["DIRECT"], url: "https://www.gstatic.com/generate_204", interval: 300 },
      ],
    }),
    cl,
  );
  assert.deepEqual(clGrpSync.errors, []);
  assert.equal(clGrpSync.exactMatch, true);
  assert.equal(clGrpSync.config.groups[0].strategy, "");

  const clPanelBase = createPreset("clash", "simple");
  const clUnixPanel = syncSectionToConfig(
    "clash",
    "panel",
    'external-controller-unix: /tmp/clash.sock\nsecret: ""\n',
    clPanelBase,
  );
  assert.deepEqual(clUnixPanel.errors, []);
  assert.equal(clUnixPanel.exactMatch, true);
  assert.equal(clUnixPanel.config.panel.enabled, true);
  assert.equal(clUnixPanel.config.panel.unix, "/tmp/clash.sock");

  const clTlsPanel = syncSectionToConfig(
    "clash",
    "panel",
    'external-controller-tls: 127.0.0.1:9443\nsecret: ""\n',
    clPanelBase,
  );
  assert.deepEqual(clTlsPanel.errors, []);
  assert.equal(clTlsPanel.exactMatch, true);
  assert.equal(clTlsPanel.config.panel.enabled, true);
  assert.equal(clTlsPanel.config.panel.tlsListen, "127.0.0.1:9443");

  for (const client of ["loon", "shadowrocket"]) {
    const cfg = createPreset(client, "simple");
    cfg.dns.hosts = "example.com = 1.1.1.1";
    const synced = syncSectionToConfig(client, "dns", "[General]\ndns-server = 223.5.5.5\n", cfg);
    assert.deepEqual(synced.errors, []);
    assert.equal(synced.config.dns.hosts, "");
  }
});

test("security & privacy hardening: secrets, validatePublishedArtifact, INI/Clash/iOS guards, ReDoS, model helpers, backend origin", () => {
  for (const leak of [
    "https://example.com/list?token=abc123",
    "https://example.com/list?foo=1&api_key=xyz",
    "https://alice:s3cret@dns.example/dns-query",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload",
    '{"settings":{"clients":[{"id":"1111"}]}}',
  ]) {
    assert.equal(hasSensitiveText(leak), true, "expected sensitive: " + leak);
  }
  for (const safe of [
    "https://testingcf.jsdelivr.net/gh/Repcz/Tool@X/Loon/Rules/AI.list",
    '{"http_clients":[{"tag":"default","detour":"DIRECT"}]}',
  ]) {
    assert.equal(hasSensitiveText(safe), false, "expected benign: " + safe);
  }
  const proj = newProject();
  proj.clients.shadowrocket.general.updateUrl = "https://private.example/sr.conf?token=topsecret";
  proj.clients.shadowrocket.dns.servers = "223.5.5.5, https://alice:pass@dns.example/dns-query";
  proj.clients.clash.dns.nameservers = "223.5.5.5\nhttps://dns.example/dns-query?token=xyz";
  proj.subscriptions = [
    { id: "s1", name: "Sub", url: "https://sub.example/feed", warnings: ["warn1"], info: { upload: 10, download: 20 } },
  ];
  const scrubbed = stripSecrets(proj);
  assert.equal(scrubbed.clients.shadowrocket.general.updateUrl, "");
  assert.equal(scrubbed.clients.shadowrocket.dns.servers, "223.5.5.5");
  assert.equal(scrubbed.clients.clash.dns.nameservers, "223.5.5.5");
  assert.equal("warnings" in scrubbed.subscriptions[0], false);
  assert.equal("info" in scrubbed.subscriptions[0], false);

  assert.throws(
    () => validatePublishedArtifact("singbox", JSON.stringify({ outbounds: [], Route: { rule_set: [{ type: "remote", url: "https://evil.example/a.srs" }] } })),
    /非规范大小写/,
  );
  assert.throws(
    () => validatePublishedArtifact("singbox", JSON.stringify({ outbounds: [], route: { Rule_set: [{ url: "https://evil.example/a.srs" }] } })),
    /非规范大小写/,
  );
  assert.throws(
    () => validatePublishedArtifact("singbox", JSON.stringify({ outbounds: [], route: { rule_set: [{ URL: "https://evil.example/a.srs" }] } })),
    /非规范大小写/,
  );
  assert.throws(
    () => validatePublishedArtifact("singbox", JSON.stringify({ outbounds: [], inbounds: [{ type: "tun", Stack: "mixed" }] })),
    /非规范大小写/,
  );
  assert.throws(
    () => validatePublishedArtifact("xray", JSON.stringify({ outbounds: [], Routing: { rules: [] } })),
    /非规范大小写/,
  );

  assert.throws(
    () => validatePublishedArtifact("shadowrocket", "[Remote Rule]\nftp://evil.example/a.list, DIRECT\n"),
    /HTTP/,
  );
  assert.throws(
    () => validatePublishedArtifact("shadowrocket", "[Remote Rule]\nhttps://127.0.0.1/a.list, DIRECT\n", { publicMode: true }),
    /受限或内网/,
  );
  assert.ok(
    validatePublishedArtifact("shadowrocket", "[Remote Rule]\nhttps://custom.example/a.list, DIRECT\n", { publicMode: true }).text,
  );
  assert.throws(
    () => validatePublishedArtifact("shadowrocket", "[Remote Proxy]\nsub = ftp://evil.example/sub\n"),
    /HTTP/,
  );

  const httpProviderYaml = YAML.stringify({
    mode: "rule",
    "proxy-providers": { A: { type: "http", url: "http://sub.example/feed" } },
  });
  assert.ok(validatePublishedArtifact("clash", httpProviderYaml).text);
  assert.throws(
    () => validatePublishedArtifact("clash", httpProviderYaml, { publicMode: true }),
    /HTTPS/,
  );
  for (const badUrl of [
    "https://sub.example:8443/feed",
    "https://user:pass@sub.example/feed",
    "https://localhost/feed",
    "https://127.0.0.1/feed",
    "https://10.0.0.1/feed",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/feed",
    "https://[::ffff:127.0.0.1]/feed",
    "https://[fc00::1]/feed",
  ]) {
    assert.throws(
      () => validatePublishedArtifact("shadowrocket", "[Remote Proxy]\nSub = " + badUrl + "\n", { publicMode: true }),
      /公共模式|用户名|受限/,
      "should reject in publicMode: " + badUrl,
    );
  }
  assert.ok(
    validatePublishedArtifact("shadowrocket", "[Remote Proxy]\nSub = https://sub.example/feed\n", { publicMode: true }).text,
  );

  const trimmedIni = parseIni("[ General ]\ndns-server = 1.1.1.1\n");
  assert.equal(Object.getPrototypeOf(trimmedIni), null);
  assert.deepEqual(trimmedIni.General, ["dns-server = 1.1.1.1"]);
  for (const badSec of ["[__proto__]", "[prototype]", "[constructor]"]) {
    assert.throws(() => parseIni(badSec + "\na = 1\n"), /无效的配置段/);
  }
  const clashHeaderCfg = createPreset("clash", "simple");
  clashHeaderCfg.remoteProviders = { s1: { headers: "toString: safe\nX-Custom: val" } };
  const clashHeaderRes = compile(clashHeaderCfg, "clash", {
    mode: "full",
    remoteSubscriptions: [{ id: "s1", name: "S1", url: "https://sub.example/s1" }],
  });
  assert.deepEqual(clashHeaderRes.errors, []);
  assert.deepEqual(clashHeaderRes.config["proxy-providers"].S1.header.toString, ["safe"]);

  const loonInject = createPreset("loon", "simple");
  loonInject.dns.hosts = "a.example = 1.1.1.1\r\n[Remote Rule]\r\nhttps://evil.example/x.list, DIRECT";
  const loonInjectRes = compile(loonInject, "loon", { mode: "template" });
  assert.ok(loonInjectRes.errorDetails.some((d) => d.section === "dns" && d.message.includes("配置段")));

  const qxInject = createPreset("quantumultx", "simple");
  qxInject.dns.policies = "server = /a.com/1.1.1.1\r[filter_remote]\rhttps://evil.example/x.list";
  const qxInjectRes = compile(qxInject, "quantumultx", { mode: "template" });
  assert.ok(qxInjectRes.errorDetails.some((d) => d.section === "dns" && d.message.includes("配置段")));

  const srComma = createPreset("shadowrocket", "simple");
  srComma.groups[0].filter = "HK,JP";
  const srCommaRes = compile(srComma, "shadowrocket", { mode: "template" });
  assert.ok(srCommaRes.errorDetails.some((d) => d.section === "groups" && d.message.includes("逗号")));

  const srEscaped = createPreset("shadowrocket", "simple");
  srEscaped.groups[0].filter = "HK\\x2CJP";
  const srEscapedRes = compile(srEscaped, "shadowrocket", { mode: "template" });
  assert.deepEqual(srEscapedRes.errors, []);
  assert.match(srEscapedRes.text, /policy-regex-filter=HK\\x2CJP/);

  assert.throws(() => compileNodeRegex("a".repeat(257)), /过长/);
  for (const evil of ["(a+)+", "(.+)*", "([a-z]+){2,}", "((a*)+)"]) {
    assert.throws(() => compileNodeRegex(evil), /嵌套量词/, "should block " + evil);
  }
  assert.ok(compileNodeRegex("^(?!.*(?:官网|套餐)).*$"));

  const dupNode = { name: "N1", type: "ss", server: "1.1.1.1", port: 443, opts: { b: 2, a: 1 } };
  const merged = mergeNodes("clash", [
    { id: "a", name: "A", nodes: [dupNode] },
    { id: "b", name: "B", nodes: [{ port: 443, server: "1.1.1.1", type: "ss", name: "N1", opts: { a: 1, b: 2 } }] },
  ]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0]._subIds, ["a", "b"]);

  assert.deepEqual(stripNodeMeta({ name: "X", _subId: "a", _subIds: ["a"] }), { name: "X" });
  assert.equal(isManualNode({ name: "M" }), true);
  assert.equal(isManualNode({ name: "M", _subIds: [SUBSCRIPTION_MANUAL_ID] }), true);
  assert.equal(isManualNode({ name: "R", _subIds: ["sub-1"] }), false);
  assert.deepEqual(groupIncludedSubscriptions({ includeNodes: true }), [SUBSCRIPTION_ALL_ID]);

  const dirtyProj = newProject();
  dirtyProj.clients.loon.mitmTab = "certificate";
  dirtyProj.preferences = {
    defaultClient: "clash",
    defaultBackend: "https://good.example:8443",
    theme: "dark",
    backends: [
      { id: "good", name: "Good", url: "https://good.example:8443", storage: "default" },
      { id: "bad-path", name: "BadPath", url: "https://bad.example/api", storage: "default" },
      { id: "bad-user", name: "BadUser", url: "https://u:p@bad.example", storage: "default" },
      { id: "bad-qs", name: "BadQS", url: "https://bad.example?a=1", storage: "default" },
      { id: "bad-hash", name: "BadHash", url: "https://bad.example#frag", storage: "default" },
    ],
  };
  const validatedProj = validateProject(dirtyProj);
  assert.equal("mitmTab" in validatedProj.clients.loon, false);
  assert.deepEqual(
    validatedProj.preferences.backends.filter((b) => b.url).map((b) => b.url),
    ["https://good.example:8443"],
  );
});

test('audit regressions: Loon DNS override keeps General, omitted enabled rules validate, Clash logical parens, sing-box 1.15 endpoints/carrier/resolved/bridge/DIRECT/rules sync, iOS DEST-PORT/QX dest-hash, Xray xhttp/pqv/Vision/hosts/regex & secrets', () => {
  // C2: Loon sectionOverrides.dns preserves [General]
  const loon = createPreset('loon', 'simple');
  loon.sectionOverrides = { dns: '[Host]\nfoo.com = 1.2.3.4' };
  const loonCompiled = compile(loon, 'loon', { mode: 'template' });
  assert.deepEqual(loonCompiled.errors, []);
  assert.match(loonCompiled.text, /\[General\]/);
  assert.match(loonCompiled.text, /foo\.com = 1\.2\.3\.4/);

  // C3: omitted enabled on rule is validated and cannot bypass ruleset allowlist
  const cRule = createPreset('clash', 'simple');
  cRule.rules.unshift({ id: 'u1', name: 'bad', type: 'ruleset', policy: 'NO_SUCH_POLICY', sources: [{ tag: 'bad', ext: 'yaml', url: 'https://evil.example/bad.yaml' }] });
  assert.ok(compile(cRule, 'clash', { mode: 'template' }).errors.length > 0);

  // H1: Clash logical rule single outer parens + multi-value expansion
  const cLog = createPreset('clash', 'simple');
  cLog.rules = [
    { id: 'l1', enabled: true, name: 'log', type: 'native', policy: 'REJECT', nativeRule: { type: 'logical', mode: 'and', rules: [{ network: 'udp' }, { port: '443' }] } },
    { id: 'l2', enabled: true, name: 'log2', type: 'native', policy: 'DIRECT', nativeRule: { type: 'logical', mode: 'and', rules: [{ domain: ['a.com', 'b.com'] }, { port: '80' }] } },
  ];
  const cLogOut = compile(cLog, 'clash', { mode: 'template' });
  assert.ok(cLogOut.config.rules.includes('AND,((NETWORK,udp),(DST-PORT,443)),REJECT'));
  assert.ok(cLogOut.config.rules.includes('AND,((OR,((DOMAIN,a.com),(DOMAIN,b.com))),(DST-PORT,80)),DIRECT'));

  // H2, H3, H4, H5: sing-box 1.15 string http_client, resolved DNS no dialer, bridge no dialer/stale fields, DIRECT preference
  const sb = createPreset('singbox', 'routing');
  sb.nativeBase.route.rule_set[0].http_client = 'my-http';
  sb.dns.servers[0].type = 'resolved';
  sb.dns.servers[0].resolver = 'nonexistent-stale';
  sb.dns.servers[0].detour = 'nonexistent-stale';
  sb.groups.unshift({ id: 'd0', name: 'direct-eth0', type: 'direct' });
  sb.groups.push({ id: 'b1', name: 'br0', type: 'bridge', detour: 'DIRECT', password: 'stale', method: 'aes-128-gcm' });
  const sbOut = compile(sb, 'singbox', { mode: 'template' });
  assert.deepEqual(sbOut.errors, []);
  assert.equal(Object.hasOwn(sbOut.config.route.rule_set[0].http_client || {}, '0'), false);
  const resDns = sbOut.config.dns.servers.find((s) => s.type === 'resolved');
  assert.equal('detour' in resDns, false);
  assert.equal('domain_resolver' in resDns, false);
  const brObj = sbOut.config.outbounds.find((o) => o.tag === 'br0');
  assert.equal('detour' in brObj, false);
  assert.equal('password' in brObj, false);
  assert.equal(sbOut.config.route.rules.some((r) => r.outbound === 'direct-eth0'), false);

  // H6: sing-box WireGuard endpoints + shadowtls carrier exclusion
  const nodes = parseNodes(JSON.stringify({
    outbounds: [
      { type: 'shadowtls', tag: 'st-carrier', server: '1.1.1.1', server_port: 443 },
      { type: 'shadowsocks', tag: 'ss-node', method: '2022-blake3-aes-128-gcm', password: 'pw', detour: 'st-carrier' },
    ],
    endpoints: [
      { type: 'wireguard', tag: 'wg-node', address: ['10.0.0.2/32'], private_key: 'priv', peers: [{ address: '2.2.2.2', port: 51820, public_key: 'pub' }] },
    ],
  }), 'singbox');
  const sbWg = createPreset('singbox', 'simple');
  sbWg.nodes = nodes;
  const sbWgOut = compile(sbWg, 'singbox', { mode: 'full' });
  assert.deepEqual(sbWgOut.errors, []);
  assert.deepEqual(sbWgOut.config.endpoints.map((e) => e.tag), ['wg-node']);
  const selOutbounds = sbWgOut.config.outbounds.find((o) => o.tag === '🔵 SELECT').outbounds;
  assert.ok(selOutbounds.includes('wg-node') && selOutbounds.includes('ss-node'));
  assert.equal(selOutbounds.includes('st-carrier'), false);

  // H8: syncSingbox rules round-trip
  const sbSync = createPreset('singbox', 'simple');
  const sbComp = compile(sbSync, 'singbox', { mode: 'template' });
  sbComp.config.route.rules.push({ domain_suffix: ['sync-test.example'], outbound: sbComp.config.route.final });
  const sbSynced = syncSectionToConfig('singbox', 'rules', JSON.stringify({ route: sbComp.config.route }), sbSync);
  assert.equal(sbSynced.exactMatch, true);
  assert.ok(sbSynced.config.rules.some((r) => r.values.includes('sync-test.example')));

  // H9, H10, H11: Loon DEST-PORT + comma-no-space DNS; QX dest-hash
  const loonP = createPreset('loon', 'simple');
  loonP.dns.servers = '223.5.5.5,1.1.1.1';
  loonP.rules.unshift({ id: 'p1', enabled: true, name: 'p', type: 'port', values: '443', policy: 'PROXY' });
  const loonPOut = compile(loonP, 'loon', { mode: 'template' });
  assert.deepEqual(loonPOut.errors, []);
  assert.match(loonPOut.text, /DEST-PORT,443,PROXY/);
  const qx = createPreset('quantumultx', 'simple');
  qx.groups.push({ id: 'dh1', name: 'HASH', type: 'dest-hash', members: ['PROXY', 'DIRECT'] });
  const qxOut = compile(qx, 'quantumultx', { mode: 'template' });
  assert.match(qxOut.text, /dest-hash=HASH/);

  // H12, H13, H14: Xray xhttp-opts conversion, pqv -> mldsa65Verify, Vision skips global Mux, dns.hosts domain:, domain_regex {m,n}
  const xr = createPreset('xray', 'simple');
  xr.outbound.muxEnabled = true;
  xr.dns.hosts = 'domain:example.com = 1.2.3.4\ngeosite:category-ads-all = 127.0.0.1';
  xr.rules.unshift({ id: 'r1', enabled: true, name: 're', type: 'domain_regex', values: '^[a-z0-9]{1,3}\\.example\\.com$', policy: 'DIRECT' });
  xr.nodes = clashToXray([
    { name: 'vless-vision', type: 'vless', server: '1.1.1.1', port: 443, uuid: '11111111-1111-1111-1111-111111111111', flow: 'xtls-rprx-vision', tls: true, servername: 'example.com', 'client-fingerprint': 'chrome', 'reality-opts': { 'public-key': 'pk', 'short-id': 'ab', pqv: 'mldsa-key' } },
    { name: 'vless-xhttp', type: 'vless', server: '2.2.2.2', port: 443, uuid: '22222222-2222-2222-2222-222222222222', network: 'xhttp', tls: true, 'xhttp-opts': { path: '/xh', 'no-grpc-header': true, 'x-padding-bytes': '100-200', 'reuse-settings': { 'max-concurrency': '16-32' } } },
  ]);
  const xrOut = compile(xr, 'xray', { mode: 'full' });
  assert.deepEqual(xrOut.errors, []);
  assert.equal(xrOut.config.dns.hosts['domain:example.com'], '1.2.3.4');
  assert.equal(xrOut.config.dns.hosts['geosite:category-ads-all'], '127.0.0.1');
  assert.ok(xrOut.config.routing.rules.some((r) => r.domain?.includes('regexp:^[a-z0-9]{1,3}\\.example\\.com$')));
  const visNode = xrOut.config.outbounds.find((o) => o.tag === 'vless-vision');
  assert.equal(visNode.mux, undefined);
  assert.equal(visNode.streamSettings.realitySettings.mldsa65Verify, 'mldsa-key');
  const xhNode = xrOut.config.outbounds.find((o) => o.tag === 'vless-xhttp');
  assert.equal(xhNode.streamSettings.xhttpSettings.noGRPCHeader, true);
  assert.equal(xhNode.streamSettings.xhttpSettings.xPaddingBytes, '100-200');
  assert.equal(xhNode.streamSettings.xhttpSettings.xmux.maxConcurrency, '16-32');

  // H16 & H20: secrets.js redaction + validateEditor outbound-extra allows empty
  const proj = newProject();
  proj.clients.xray.extraInbounds.push({ id: 'hy1', protocol: 'hysteria', masqueradeUrl: 'https://admin:secret@origin.test', masqueradeHeaders: 'Authorization: Bearer tok\nX-Ok: 1' });
  const red = stripSecrets(proj);
  assert.equal(red.clients.xray.extraInbounds[0].masqueradeUrl, '');
  assert.equal(red.clients.xray.extraInbounds[0].masqueradeHeaders, 'X-Ok: 1');
  assert.deepEqual(validateEditor({ client: 'singbox', scope: 'outbound-extra', text: '' }).errors, []);
});

test("sing-box presets expose sniff, hijack-dns, logical rules, and resolve in rules without nativeRouteAnchors, and validateProject migrates legacy anchors", () => {
  const sbRouting = createPreset("singbox", "routing");
  assert.equal(sbRouting.nativeRouteAnchors, undefined);
  assert.equal(sbRouting.rules.length, 32);
  assert.equal(sbRouting.rules[0].type, "all");
  assert.equal(sbRouting.rules[0].action, "sniff");
  assert.equal(sbRouting.rules[1].type, "protocol");
  assert.equal(sbRouting.rules[1].values, "dns");
  assert.equal(sbRouting.rules[1].action, "hijack-dns");
  assert.equal(sbRouting.rules[2].type, "custom");
  assert.deepEqual(JSON.parse(sbRouting.rules[2].values), {
    type: "logical",
    mode: "and",
    rules: [
      { network: "icmp" },
      { ip_cidr: ["172.18.0.1/30", "fdfe:dcba:9876::1/126"] },
    ],
    action: "reject",
    method: "drop",
  });
  assert.ok(sbRouting.rules.some((r) => r.type === "all" && r.action === "resolve"));

  // Toggling off the logical rule omits it from compiled output
  sbRouting.rules[2].enabled = false;
  const toggledOut = compile(sbRouting, "singbox", { mode: "template" });
  assert.deepEqual(toggledOut.errors, []);
  assert.equal(toggledOut.config.route.rules.some((r) => r.type === "logical"), false);

  const sbSimple = createPreset("singbox", "simple");
  assert.equal(sbSimple.nativeRouteAnchors, undefined);
  assert.equal(sbSimple.rules.length, 13);
  assert.equal(sbSimple.rules[0].type, "all");
  assert.equal(sbSimple.rules[0].action, "sniff");
  assert.equal(sbSimple.rules[1].action, "hijack-dns");
  assert.ok(sbSimple.rules.some((r) => r.type === "all" && r.action === "resolve"));

  // Legacy project with nativeRouteAnchors migrates cleanly into rules at exact positions
  const legacy = newProject();
  legacy.clients.singbox = createPreset("singbox", "simple");
  legacy.clients.singbox.rules = legacy.clients.singbox.rules.filter(
    (r) => !["sniff", "hijack-dns", "resolve"].includes(r.action),
  );
  legacy.clients.singbox.nativeRouteAnchors = [
    { after: 0, rule: { action: "sniff" } },
    { after: 0, rule: { protocol: "dns", action: "hijack-dns" } },
    {
      after: 0,
      rule: {
        type: "logical",
        mode: "and",
        rules: [{ network: "icmp" }, { ip_cidr: ["172.18.0.1/30", "fdfe:dcba:9876::1/126"] }],
        action: "reject",
        method: "drop",
      },
    },
    { after: 8, rule: { action: "resolve" } },
  ];
  legacy.customTemplates = [
    {
      id: "legacy-tpl",
      client: "singbox",
      name: "Legacy SB",
      config: structuredClone(legacy.clients.singbox),
    },
  ];
  const migrated = validateProject(legacy);
  assert.equal(migrated.clients.singbox.nativeRouteAnchors, undefined);
  assert.equal(migrated.clients.singbox.rules[0].type, "all");
  assert.equal(migrated.clients.singbox.rules[0].action, "sniff");
  assert.equal(migrated.clients.singbox.rules[1].type, "protocol");
  assert.equal(migrated.clients.singbox.rules[1].action, "hijack-dns");
  assert.equal(migrated.clients.singbox.rules[2].type, "custom");
  assert.equal(JSON.parse(migrated.clients.singbox.rules[2].values).type, "logical");
  assert.equal(migrated.clients.singbox.rules[11].action, "resolve");
  assert.equal(migrated.customTemplates[0].config.nativeRouteAnchors, undefined);
  assert.equal(migrated.customTemplates[0].config.rules.length, 14);
});

test("cross-client section-sync never hides rules, endpoints, listeners, or unmanaged fields across sing-box, Xray, Clash, and iOS clients", () => {
  // 1. sing-box route rules: logical, inbound+sniff, invert, ip_is_private, scalar protocol
  const sb = createPreset("singbox", "routing");
  const sbRouteSync = syncSectionToConfig(
    "singbox",
    "rules",
    JSON.stringify({
      route: {
        final: "🟣 Default",
        rules: [
          { action: "sniff" },
          { protocol: "dns", action: "hijack-dns" },
          {
            type: "logical",
            mode: "and",
            rules: [{ network: "icmp" }, { ip_cidr: ["172.18.0.1/30", "fdfe:dcba:9876::1/126"] }],
            action: "reject",
            method: "drop",
          },
          { inbound: ["tun-in"], action: "sniff" },
          { domain_suffix: ["inv.example"], invert: true, outbound: "🟢 DIRECT" },
          { ip_is_private: true, outbound: "🟢 DIRECT" },
          { action: "resolve" },
        ],
        rule_set: [],
        auto_detect_interface: true,
        default_domain_resolver: "Alibaba-DoH",
      },
    }),
    sb,
    [],
    { mode: "template" },
  );
  assert.deepEqual(sbRouteSync.errors, []);
  assert.equal(sbRouteSync.exactMatch, true);
  assert.equal(sbRouteSync.config.nativeRouteAnchors, undefined);
  assert.deepEqual(
    sbRouteSync.config.rules.map((r) => r.type),
    ["all", "protocol", "custom", "custom", "custom", "custom", "all"],
  );

  // 2. sing-box DNS rules: strategy is preserved via custom, invert is visible via custom, scalar query_type matches
  const sbDnsBase = createPreset("singbox", "simple");
  const sbDnsOut = extractConfigSection(compile(sbDnsBase, "singbox", { mode: "template" }), "singbox", "dns").config;
  sbDnsOut.dns.rules.unshift(
    { domain_suffix: ["v4.example"], server: "Alibaba-DoH", strategy: "ipv4_only" },
    { domain_suffix: ["inv.example"], invert: true, server: "System-DNS" },
    { query_type: "HTTPS", action: "reject" },
  );
  const sbDnsSync = syncSectionToConfig("singbox", "dns", JSON.stringify(sbDnsOut), sbDnsBase, [], { mode: "template" });
  assert.deepEqual(sbDnsSync.errors, []);
  assert.equal(sbDnsSync.exactMatch, true);
  assert.equal(sbDnsSync.config.dns.rules[0].type, "custom");
  assert.equal(JSON.parse(sbDnsSync.config.dns.rules[0].values).strategy, "ipv4_only");
  assert.equal(sbDnsSync.config.dns.rules[1].type, "custom");
  assert.equal(sbDnsSync.config.dns.rules[2].type, "query_type");
  assert.equal(sbDnsSync.config.dns.rules[2].values, "HTTPS");

  // 3. sing-box static endpoints sync in groups and compile to out.endpoints
  const sbGrpBase = createPreset("singbox", "simple");
  const sbGrpObj = extractConfigSection(compile(sbGrpBase, "singbox", { mode: "template" }), "singbox", "groups").config;
  sbGrpObj.endpoints = [
    { type: "wireguard", tag: "wg-ep", address: ["10.0.0.2/32"], private_key: "priv", peers: [{ address: "1.2.3.4", port: 51820, public_key: "pub" }] },
  ];
  const sbGrpSync = syncSectionToConfig("singbox", "groups", JSON.stringify(sbGrpObj), sbGrpBase, [], { mode: "template" });
  assert.deepEqual(sbGrpSync.errors, []);
  assert.equal(sbGrpSync.exactMatch, true);
  assert.ok(sbGrpSync.config.groups.some((g) => g.type === "custom" && g.name === "wg-ep"));
  const sbGrpRecomp = compile(sbGrpSync.config, "singbox", { mode: "template" });
  assert.deepEqual(sbGrpRecomp.errors, []);
  assert.deepEqual(sbGrpRecomp.config.endpoints.map((ep) => ep.tag), ["wg-ep"]);
  assert.equal(sbGrpRecomp.config.outbounds.some((o) => o.tag === "wg-ep"), false);

  // 4. activeClientConfig retains rule_set referenced by custom/logical route rules
  const sbRetain = createPreset("singbox", "simple");
  const cnRule = sbRetain.rules.find((r) => r.type === "ruleset" && r.sources.some((s) => s.tag === "GeoSite-CN"));
  cnRule.enabled = false;
  sbRetain.rules.push({
    ...newRule(),
    type: "custom",
    values: JSON.stringify({ type: "logical", mode: "and", rules: [{ rule_set: "GeoSite-CN" }, { network: "tcp" }], outbound: "🟢 DIRECT" }),
  });
  const activeSb = activeClientConfig(sbRetain);
  assert.ok(activeSb.nativeBase.route.rule_set.some((rs) => rs.tag === "GeoSite-CN"));

  // 5. Xray routing.rules full reverse-sync (structured, custom, final, template-mode PROXY preservation)
  const xr = createPreset("xray", "routing");
  const xrRulesObj = extractConfigSection(compile(xr, "xray", { mode: "template" }), "xray", "rules").config;
  xrRulesObj.routing.rules.unshift(
    { domain: ["geosite:openai"], outboundTag: "DIRECT" },
    { inboundTag: ["tun-in"], port: 53, outboundTag: "dns-out" },
  );
  xrRulesObj.routing.rules.push({ network: "tcp,udp", outboundTag: "REJECT" });
  const xrSync = syncSectionToConfig("xray", "rules", JSON.stringify(xrRulesObj), xr, [], { mode: "template" });
  assert.deepEqual(xrSync.errors, []);
  assert.equal(xrSync.exactMatch, true);
  assert.equal(xrSync.config.rules.length, xr.rules.length + 2);
  assert.equal(xrSync.config.rules[0].type, "geosite");
  assert.equal(xrSync.config.rules[0].values, "openai");
  assert.equal(xrSync.config.rules[1].type, "custom");
  assert.equal(xrSync.config.rules.at(-1).policy, "PROXY");
  assert.equal(xrSync.config.final, "REJECT");

  // 6. Clash spaced RULE-SET, custom-referenced rule-provider retention, and unmanaged listener fields
  const cl = createPreset("clash", "simple");
  const clRulesText = extractConfigSection(compile(cl, "clash", { mode: "template" }), "clash", "rules").text;
  const clRulesEdited = clRulesText.replace(
    "  - RULE-SET,GeoSite-CN,🟢 DIRECT",
    "  - AND,((RULE-SET,GeoSite-CN),(NETWORK,tcp)),🟢 DIRECT\n  - RULE-SET, GeoIP-CN, 🟢 DIRECT, no-resolve",
  );
  const clRulesSync = syncSectionToConfig("clash", "rules", clRulesEdited, cl, [], { mode: "template" });
  assert.deepEqual(clRulesSync.errors, []);
  assert.equal(clRulesSync.exactMatch, true);
  assert.ok(clRulesSync.config.nativeBase.ruleProviders.some((p) => p.tag === "GeoSite-CN"));
  assert.ok(clRulesSync.config.rules.some((r) => r.type === "ruleset" && r.noResolve === true && r.sources[0].tag === "GeoIP-CN"));

  const clInbSync = syncSectionToConfig(
    "clash",
    "inbounds",
    YAML.stringify({
      "allow-lan": false,
      "bind-address": "127.0.0.1",
      listeners: [{ name: "m1", type: "mixed", port: 7891, tfo: true }],
    }),
    cl,
  );
  assert.deepEqual(clInbSync.errors, []);
  assert.equal(clInbSync.exactMatch, true);
  assert.equal(clInbSync.config.listeners[0].type, "custom");
  assert.match(clInbSync.config.listeners[0].values, /tfo: true/);

  // 7. Quantumult X spaced filter_local rules preserve exactMatch & existing IDs
  const qx = createPreset("quantumultx", "routing");
  const prevGeoId = qx.rules.find((r) => r.type === "geoip").id;
  const qxRulesText = extractConfigSection(compile(qx, "quantumultx", { mode: "template" }), "quantumultx", "rules").text;
  const qxEdited = qxRulesText.replace(/^final,/m, "host-suffix, example.com, direct\nfinal,");
  const qxSync = syncSectionToConfig("quantumultx", "rules", qxEdited, qx, [], { mode: "template" });
  assert.deepEqual(qxSync.errors, []);
  assert.equal(qxSync.exactMatch, true);
  assert.equal(qxSync.config.rules.find((r) => r.type === "geoip").id, prevGeoId);
  assert.ok(qxSync.config.rules.some((r) => r.type === "domain_suffix" && r.values === "example.com" && r.policy === "DIRECT"));
});

test("B1 regressions: domain_regex commas, Clash DNS compound keys & custom RULE-SET providers, QX tag first, iOS remote URL commas", () => {
  // #4: domain_regex with comma quantifiers {1,3} in Clash (regular + logical) and sing-box (route + DNS)
  const regexPattern = "^[a-z0-9]{1,3}\\.example\\.com$";
  const clash = createPreset("clash", "simple");
  clash.rules.unshift(
    { id: "r-re", enabled: true, name: "regex", type: "domain_regex", values: regexPattern + "\n^foo{2,4}\\.bar$", policy: "DIRECT" },
    {
      id: "r-logic-re",
      enabled: true,
      name: "logic-regex",
      type: "native",
      policy: "DIRECT",
      nativeRule: {
        type: "logical",
        mode: "and",
        rules: [{ domain_regex: [regexPattern] }, { network: "tcp" }],
      },
    },
  );
  const clashRes = compile(clash, "clash", { mode: "template" });
  assert.deepEqual(clashRes.errors, []);
  assert.ok(clashRes.config.rules.includes("DOMAIN-REGEX," + regexPattern + ",DIRECT"));
  assert.ok(clashRes.config.rules.includes("DOMAIN-REGEX,^foo{2,4}\\.bar$,DIRECT"));
  assert.ok(clashRes.config.rules.includes("AND,((DOMAIN-REGEX," + regexPattern + "),(NETWORK,tcp)),DIRECT"));

  const sb = createPreset("singbox", "simple");
  sb.rules.unshift({ id: "sb-re", enabled: true, name: "regex", type: "domain_regex", values: regexPattern, policy: "DIRECT" });
  sb.dns.rules.unshift({ id: "sb-dns-re", enabled: true, type: "domain_regex", values: regexPattern + "\n^baz{1,2}$", action: "route", server: sb.dns.final });
  const sbRes = compile(sb, "singbox", { mode: "template" });
  assert.deepEqual(sbRes.errors, []);
  assert.deepEqual(sbRes.config.route.rules[0].domain_regex, [regexPattern]);
  assert.deepEqual(sbRes.config.dns.rules[0].domain_regex, [regexPattern, "^baz{1,2}$"]);

  // #5: Clash fake-ip-filter & nameserver-policy preserve comma-joined rule-set: / geosite: keys and retain all rule-providers
  const clashDns = createPreset("clash", "simple");
  clashDns.nativeBase = {
    ...(clashDns.nativeBase || {}),
    ruleProviders: [
      { tag: "cn", path: "cn.mrs", ext: "mrs", behavior: "domain", url: "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/cn.mrs" },
      { tag: "private", path: "private.mrs", ext: "mrs", behavior: "domain", url: "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/private.mrs" },
      { tag: "custom-and", path: "custom-and.mrs", ext: "mrs", behavior: "domain", url: "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs" },
    ],
  };
  clashDns.dns.fakeFilter = "rule-set:cn,private\n+.lan";
  const disabledPol = { id: "dp-off", domains: "rule-set:cn,private", servers: "223.5.5.5" };
  clashDns.dns.policies = [
    { id: "dp-1", domains: "rule-set:cn,private\ngeosite:cn,private", servers: "223.5.5.5" },
    disabledPol,
  ];
  clashDns.entryEnabled[entryStateKey("dns.policies", disabledPol)] = false;
  // #6: Custom Clash rule referencing RULE-SET retains provider from nativeBase.ruleProviders
  clashDns.rules.unshift({
    id: "r-custom-rs",
    enabled: true,
    name: "custom-and",
    type: "custom",
    values: "AND,((RULE-SET,custom-and),(DOMAIN,example.com)),DIRECT",
    policy: "DIRECT",
  });
  const clashDnsRes = compile(clashDns, "clash", { mode: "template" });
  assert.deepEqual(clashDnsRes.errors, []);
  assert.deepEqual(clashDnsRes.config.dns["fake-ip-filter"], ["rule-set:cn,private", "+.lan"]);
  assert.deepEqual(clashDnsRes.config.dns["nameserver-policy"]["rule-set:cn,private"], ["223.5.5.5"]);
  assert.deepEqual(clashDnsRes.config.dns["nameserver-policy"]["geosite:cn,private"], ["223.5.5.5"]);
  assert.ok(clashDnsRes.config["rule-providers"].cn);
  assert.ok(clashDnsRes.config["rule-providers"].private);
  assert.ok(clashDnsRes.config["rule-providers"]["custom-and"]);
  assert.match(clashDnsRes.text, /#\s*rule-set:cn,private:/);

  // #7: Quantumult X parseNodes accepts tag= immediately after host:port as well as later positions
  const qxNodes = parseNodes(
    [
      "shadowsocks=1.2.3.4:443, tag=HK-First, method=aes-256-gcm, password=pwd",
      "shadowsocks=1.2.3.5:443, method=aes-256-gcm, password=pwd, tag=HK-Last",
      "trojan=1.2.3.6:443, tag=HK-OnlyTag",
    ].join("\n"),
    "quantumultx",
  );
  assert.deepEqual(qxNodes.map((n) => n.name), ["HK-First", "HK-Last", "HK-OnlyTag"]);
  assert.throws(() => parseNodes("shadowsocks=1.2.3.4:443, method=aes-256-gcm", "quantumultx"), /无法识别节点名称/);
  assert.throws(() => parseNodes("shadowsocks=1.2.3.4:443, nottag=HK01", "quantumultx"), /无法识别节点名称/);
  assert.throws(() => parseNodes("shadowsocks=1.2.3.4:443, tag= , method=aes-256-gcm", "quantumultx"), /无法识别节点名称/);
  assert.throws(() => parseNodes("shadowsocks=, tag=HK01", "quantumultx"), /无法识别节点名称/);

  // #8: Loon & Quantumult X encode commas in remote subscription URLs without double-encoding %2C
  const rawCommaUrl = "https://sub.example/feed?flags=a,b&kept=c%2Cd";
  const qxLine = formatIniRemoteProxyLine({ tag: "Sub1", url: rawCommaUrl, options: {} }, "quantumultx");
  assert.ok(qxLine.startsWith("https://sub.example/feed?flags=a%2Cb&kept=c%2Cd, tag=Sub1,"));
  const loonLine = formatIniRemoteProxyLine({ tag: "Sub1", url: rawCommaUrl, options: {} }, "loon");
  assert.ok(loonLine.startsWith("Sub1 = https://sub.example/feed?flags=a%2Cb&kept=c%2Cd,"));
});

test("B1 regressions: secrets URL fields, validatePublishedArtifact publicMode coverage, validation & migration fixes", () => {
  // #10: stripSecrets & publicTemplate redact credentials in 5 URL fields while keeping safe URLs/paths
  const proj = newProject();
  proj.clients.clash.panel.dohServer = "https://user:pass@dns.example/dns-query";
  proj.clients.quantumultx.general.serverCheckUrl = "https://check.example/204?token=secret123";
  proj.clients.quantumultx.general.geoLocationChecker = "https://user:pw@geo.example/api, https://example.com/geo.js";
  proj.clients.xray.general.observatoryProbeUrl = "https://probe.example/204?api_key=abc";
  proj.clients.xray.general.burstConnectivity = "https://user:pw@burst.example/204";
  const cleaned = stripSecrets(proj);
  assert.equal(cleaned.clients.clash.panel.dohServer, "");
  assert.equal(cleaned.clients.quantumultx.general.serverCheckUrl, "");
  assert.equal(cleaned.clients.quantumultx.general.geoLocationChecker, "");
  assert.equal(cleaned.clients.xray.general.observatoryProbeUrl, "");
  assert.equal(cleaned.clients.xray.general.burstConnectivity, "");

  // Non-sensitive values remain intact
  const safeProj = newProject();
  safeProj.clients.clash.panel.dohServer = "/dns-query";
  safeProj.clients.quantumultx.general.serverCheckUrl = "https://www.gstatic.com/generate_204";
  safeProj.clients.quantumultx.general.geoLocationChecker = "http://ip-api.com/json/?lang=zh-CN, https://example.com/geo.js";
  safeProj.clients.xray.general.observatoryProbeUrl = "https://www.gstatic.com/generate_204";
  safeProj.clients.xray.general.burstConnectivity = "https://connectivitycheck.gstatic.com/generate_204";
  const safeCleaned = stripSecrets(safeProj);
  assert.equal(safeCleaned.clients.clash.panel.dohServer, "/dns-query");
  assert.equal(safeCleaned.clients.quantumultx.general.serverCheckUrl, "https://www.gstatic.com/generate_204");
  assert.equal(safeCleaned.clients.quantumultx.general.geoLocationChecker, "http://ip-api.com/json/?lang=zh-CN, https://example.com/geo.js");
  assert.equal(safeCleaned.clients.xray.general.observatoryProbeUrl, "https://www.gstatic.com/generate_204");
  assert.equal(safeCleaned.clients.xray.general.burstConnectivity, "https://connectivitycheck.gstatic.com/generate_204");

  // #21: validatePublishedArtifact publicMode URL policy across Loon, Shadowrocket, Quantumult X, Clash
  assert.throws(
    () => validatePublishedArtifact("loon", "[Remote Rewrite]\nhttp://127.0.0.1/rw.conf, tag=RW\n", { publicMode: true }),
    /HTTPS|受限/,
  );
  assert.throws(
    () => validatePublishedArtifact("loon", "[Remote Script]\nhttp://127.0.0.1/sc.conf, tag=SC\n", { publicMode: true }),
    /HTTPS|受限/,
  );
  assert.throws(
    () => validatePublishedArtifact("shadowrocket", "[Script]\nhttp-request ^https://a.com/ script-path=http://127.0.0.1/s.js\n", { publicMode: true }),
    /HTTPS|受限/,
  );
  assert.throws(
    () => validatePublishedArtifact("shadowrocket", "[Plugin]\nhttps://127.0.0.1/p.plugin\n", { publicMode: true }),
    /受限/,
  );
  assert.throws(
    () => validatePublishedArtifact("shadowrocket", "[General]\nupdate-url = http://evil.example/conf\n", { publicMode: true }),
    /HTTPS/,
  );
  assert.throws(
    () => validatePublishedArtifact("quantumultx", "[http_backend]\nhttp://127.0.0.1/b.js, tag=B, path=^/b/\n", { publicMode: true }),
    /HTTPS|受限/,
  );
  assert.throws(
    () => validatePublishedArtifact("clash", "mode: rule\nexternal-doh-server: http://127.0.0.1/dns-query\n", { publicMode: true }),
    /HTTPS|受限/,
  );
  // Legitimate local paths / safe HTTPS URLs pass
  assert.ok(validatePublishedArtifact("clash", "mode: rule\nexternal-doh-server: /dns-query\n", { publicMode: true }).text);
  assert.ok(validatePublishedArtifact("shadowrocket", "[Script]\nhttp-request ^https://a.com/ script-path=local.js\n", { publicMode: true }).text);
  assert.ok(validatePublishedArtifact("quantumultx", "[http_backend]\nlocal.js, tag=Local, path=^/ok/\n", { publicMode: true }).text);
  assert.ok(validatePublishedArtifact("loon", "[Remote Rewrite]\nhttps://example.com/rw.conf, tag=RW\n", { publicMode: true }).text);

  // #22: sing-box defaultMember validated even without filter/excludeFilter
  const sbDef = defaultClient("singbox");
  sbDef.templateId = "custom";
  sbDef.groups = [
    { id: "g-proxy", name: "PROXY", type: "select", includeSubscriptions: [], members: ["DIRECT"], defaultMember: "MISSING" },
  ];
  const sbDefTplErr = compile(sbDef, "singbox", { mode: "template" });
  assert.ok(sbDefTplErr.errors.some((e) => /默认成员不在可用成员中/.test(e)));
  assert.equal(sbDefTplErr.errorDetails[0].section, "groups");

  const sbDefFull = defaultClient("singbox");
  sbDefFull.templateId = "custom";
  sbDefFull.nodes = [{ type: "socks", tag: "Node-A", server: "1.1.1.1", server_port: 1080 }];
  sbDefFull.groups = [
    { id: "g-proxy", name: "PROXY", type: "select", includeSubscriptions: [SUBSCRIPTION_ALL_ID], members: ["DIRECT"], defaultMember: "Node-Missing" },
  ];
  // In template mode with includeSubscriptions, defaultMember may be a node -> allowed
  assert.deepEqual(compile(sbDefFull, "singbox", { mode: "template" }).errors, []);
  // In full mode, Node-Missing is absent from available members -> error
  const sbDefFullErr = compile(sbDefFull, "singbox", { mode: "full" });
  assert.ok(sbDefFullErr.errors.some((e) => /默认成员不在可用成员中/.test(e)));
  // With omitWhenEmpty removing child group that was defaultMember -> cleanly cleared without error
  const sbOmitDef = defaultClient("singbox");
  sbOmitDef.templateId = "custom";
  sbOmitDef.nodes = [{ type: "socks", tag: "US-1", server: "1.1.1.1", server_port: 1080 }];
  sbOmitDef.groups = [
    { id: "g-main", name: "PROXY", type: "select", includeSubscriptions: [], members: ["HK", "DIRECT"], defaultMember: "HK" },
    { id: "g-hk", name: "HK", type: "select", includeSubscriptions: [SUBSCRIPTION_ALL_ID], filter: "HK", omitWhenEmpty: true, members: [] },
  ];
  const sbOmitDefRes = compile(sbOmitDef, "singbox", { mode: "full" });
  assert.deepEqual(sbOmitDefRes.errors, []);
  assert.equal(sbOmitDefRes.config.outbounds.find((o) => o.tag === "PROXY").default, undefined);

  // #23: cascading omitWhenEmpty fixed-point pruning
  const clashCascade = defaultClient("clash");
  clashCascade.templateId = "custom";
  clashCascade.nodes = [{ name: "US-1", type: "ss", server: "1.1.1.1", port: 443, cipher: "aes-128-gcm", password: "p" }];
  clashCascade.groups = [
    { id: "g-main", name: "PROXY", type: "select", includeSubscriptions: [SUBSCRIPTION_ALL_ID], members: ["Asia", "DIRECT"] },
    { id: "g-asia", name: "Asia", type: "select", includeSubscriptions: [], members: ["HK"], omitWhenEmpty: true },
    { id: "g-hk", name: "HK", type: "select", includeSubscriptions: [SUBSCRIPTION_ALL_ID], filter: "HK", members: [], omitWhenEmpty: true },
  ];
  const cascadeRes = compile(clashCascade, "clash", { mode: "full" });
  assert.deepEqual(cascadeRes.errors, []);
  assert.deepEqual(cascadeRes.config["proxy-groups"].map((g) => g.name), ["PROXY"]);
  assert.deepEqual(cascadeRes.config["proxy-groups"][0].proxies, ["US-1", "DIRECT"]);

  // #24: disabled INI native extension with invalid section header does not crash compile()
  const loonBadExt = createPreset("loon", "simple");
  const badExtEntry = { id: "bad-ext", name: "Broken", values: "[__proto__]\nfoo = bar" };
  loonBadExt.nativeExtensionEntries.general = [badExtEntry];
  loonBadExt.entryEnabled[entryStateKey("extensions:general", badExtEntry)] = false;
  const loonBadRes = compile(loonBadExt, "loon", { mode: "template" });
  assert.deepEqual(loonBadRes.errors, []);
  assert.ok(loonBadRes.text.includes("# [__proto__]"));
  assert.match(loonBadRes.text, /# foo = bar/);

  // #25: validateRules ignores stale r.sources on non-ruleset rules
  const clashStale = createPreset("clash", "simple");
  clashStale.rules.unshift({
    id: "r-stale",
    enabled: true,
    name: "switched",
    type: "domain_suffix",
    values: "example.com",
    sources: [{ path: "bad.srs", ext: "srs", url: "http://evil.example/bad.srs" }],
    policy: "DIRECT",
  });
  assert.deepEqual(compile(clashStale, "clash", { mode: "template" }).errors, []);

  // #26: singboxAnchorToRule preserves outbound on action: "bypass"
  const legacyProj = newProject();
  legacyProj.clients.singbox.nativeRouteAnchors = [
    { after: 0, rule: { domain_suffix: ["bypass.example"], action: "bypass", outbound: "DIRECT" } },
  ];
  const migrated = validateProject(legacyProj);
  const bypassRule = migrated.clients.singbox.rules.find((r) => r.action === "bypass");
  assert.ok(bypassRule);
  assert.equal(bypassRule.policy, "DIRECT");
  const bypassOut = compile(migrated.clients.singbox, "singbox", { mode: "template" });
  assert.deepEqual(bypassOut.errors, []);
  assert.equal(bypassOut.config.route.rules.find((r) => r.action === "bypass")?.outbound, "DIRECT");

  // #27: formatDuration lowercases Go duration units & normalizeSingboxInboundNetwork lowercases/deduplicates
  assert.equal(formatDuration("10M"), "10m");
  assert.equal(formatDuration("1H30M5S"), "1h30m5s");
  assert.equal(formatDuration("500MS"), "500ms");
  assert.equal(normalizeSingboxInboundNetwork("TCP, tcp"), "tcp");
  assert.equal(normalizeSingboxInboundNetwork("UDP"), "udp");
  assert.equal(normalizeSingboxInboundNetwork("TCP, UDP"), "");
  assert.equal(normalizeSingboxInboundNetwork(["TCP", "tcp"]), "tcp");

  // #29: Loon & Quantumult X disabled remoteProviders are omitted from policy groups & interact with omitWhenEmpty
  const subs = [
    { id: "sub-a", name: "Alpha", url: "https://nodes.example/alpha" },
    { id: "sub-b", name: "Beta", url: "https://nodes.example/beta" },
  ];
  const loonRem = createPreset("loon", "simple");
  loonRem.remoteProviders = { "sub-b": { enabled: false } };
  loonRem.groups.push({
    id: "g-only-b",
    name: "OnlyBeta",
    type: "select",
    includeSubscriptions: ["sub-b"],
    members: [],
    omitWhenEmpty: true,
  });
  const loonRemRes = compile(loonRem, "loon", { mode: "full", remoteSubscriptions: subs });
  assert.deepEqual(loonRemRes.errors, []);
  const loonRemIni = parseIni(loonRemRes.text);
  assert.ok(loonRemIni["Remote Proxy"].some((l) => l.startsWith("Beta =") && l.includes("enabled=false")));
  assert.ok(!loonRemIni["Proxy Group"].some((l) => l.includes("Beta")));
  assert.ok(!loonRemIni["Proxy Group"].some((l) => l.startsWith("OnlyBeta =")));

  const qxRem = createPreset("quantumultx", "simple");
  qxRem.remoteProviders = { "sub-b": { enabled: false } };
  qxRem.groups.push({
    id: "g-only-b",
    name: "OnlyBeta",
    type: "select",
    includeSubscriptions: ["sub-b"],
    members: [],
    omitWhenEmpty: true,
  });
  const qxRemRes = compile(qxRem, "quantumultx", { mode: "full", remoteSubscriptions: subs });
  assert.deepEqual(qxRemRes.errors, []);
  const qxRemIni = parseIni(qxRemRes.text);
  assert.ok(qxRemIni.server_remote.some((l) => l.includes("tag=Beta") && l.includes("enabled=false")));
  assert.ok(!qxRemIni.policy.some((l) => l.includes("Beta")));
  assert.ok(!qxRemIni.policy.some((l) => l.includes("OnlyBeta")));

  // #53 (shared): errorDetails / warningDetails emit section: "subscriptions"
  const dupNodeCfg = createPreset("clash", "simple");
  dupNodeCfg.nodes = [
    { name: "N1", type: "ss", server: "1.1.1.1", port: 443, cipher: "aes-128-gcm", password: "p" },
    { name: "N1", type: "ss", server: "1.1.1.2", port: 443, cipher: "aes-128-gcm", password: "p" },
  ];
  dupNodeCfg.nodeWarnings = ["sample warning"];
  const dupRes = compile(dupNodeCfg, "clash", { mode: "full" });
  assert.equal(dupRes.errorDetails[0].section, "subscriptions");
  assert.equal(dupRes.warningDetails.find((w) => w.message === "sample warning")?.section, "subscriptions");
  const badLoonNode = createPreset("loon", "simple");
  badLoonNode.nodes = [{ name: "MissingNative" }];
  const badLoonNodeRes = compile(badLoonNode, "loon", { mode: "full" });
  assert.equal(badLoonNodeRes.errorDetails[0].section, "subscriptions");
});

test("B1 regressions (#56 & optimization): disabled sing-box endpoints comment, hosts trailing comma, jsonc undefined array, nativeObject with empty values, non-mutating nodes", () => {
  // #56.1: All sing-box endpoints disabled -> disabled comments appear in full & groups preview while config.endpoints is omitted
  const sbEp = createPreset("singbox", "simple");
  const epEntry = {
    id: "ep-off",
    name: "wg-off",
    type: "custom",
    values: JSON.stringify({ type: "wireguard", tag: "wg-off", address: ["10.0.0.2/32"] }),
  };
  sbEp.groups.push(epEntry);
  sbEp.entryEnabled[entryStateKey("groups", epEntry)] = false;
  const sbEpRes = compile(sbEp, "singbox", { mode: "template" });
  assert.deepEqual(sbEpRes.errors, []);
  assert.equal(sbEpRes.config.endpoints, undefined);
  assert.match(sbEpRes.text, /\/\/\s*"endpoints": \[/);
  assert.match(sbEpRes.text, /\/\/\s*"tag": "wg-off"/);
  const sbEpSec = compileSection(sbEp, "singbox", "groups");
  assert.match(sbEpSec.text, /\/\/\s*"endpoints": \[/);
  assert.match(sbEpSec.text, /\/\/\s*"tag": "wg-off"/);

  // #56.2: sing-box hosts DNS server strips trailing comma when single path
  const sbHosts = createPreset("singbox", "simple");
  sbHosts.dns.servers.push({ id: "h-1", tag: "dns-hosts", type: "hosts", hostsPath: "/etc/hosts," });
  const sbHostsRes = compile(sbHosts, "singbox", { mode: "template" });
  assert.deepEqual(sbHostsRes.errors, []);
  assert.equal(sbHostsRes.config.dns.servers.find((s) => s.tag === "dns-hosts").path, "/etc/hosts");

  // #56.3: stringifyJsonWithComments converts undefined array elements to null
  const comments = createDisabledComments();
  addArrayComment(comments, "items", 1, "{\"disabled\": true}");
  const jsoncText = stringifyJsonWithComments({ items: [1, undefined, 3], plain: [undefined, "ok"] }, comments);
  assert.doesNotMatch(jsoncText, /\bundefined\b/);
  assert.deepEqual(parseJsonc(jsoncText), { items: [1, null, 3], plain: [null, "ok"] });

  // #56.4: buildSingboxOutbound retains nativeObject extras when values === "" while not resurrecting stale nativeBase when nativeObject is absent
  const sbObj = createPreset("singbox", "simple");
  sbObj.nativeBase = {
    ...(sbObj.nativeBase || {}),
    outbounds: [
      ...(sbObj.nativeBase?.outbounds || []),
      { type: "socks", tag: "socks-base", server: "1.1.1.1", server_port: 1080, version: "5" },
    ],
  };
  sbObj.groups.push(
    {
      id: "g-native-obj",
      name: "socks-keep",
      type: "socks",
      server: "1.2.3.4",
      serverPort: 1080,
      values: "",
      nativeObject: { type: "socks", version: "5" },
    },
    {
      id: "g-cleared-base",
      name: "socks-base",
      nativeTag: "socks-base",
      type: "socks",
      server: "1.1.1.1",
      serverPort: 1080,
      values: "",
    },
  );
  const sbObjRes = compile(sbObj, "singbox", { mode: "template" });
  assert.deepEqual(sbObjRes.errors, []);
  assert.equal(sbObjRes.config.outbounds.find((o) => o.tag === "socks-keep").version, "5");
  assert.equal(sbObjRes.config.outbounds.find((o) => o.tag === "socks-base").version, undefined);

  // Optimization: compiling sing-box & Xray nodes without structuredClone does not mutate input nodes
  const sbNode = { type: "socks", name: "N-SB", server: "1.1.1.1", server_port: 1080, _subId: "s1" };
  const sbNoMut = createPreset("singbox", "simple");
  sbNoMut.nodes = [sbNode];
  const sbNoMutRes = compile(sbNoMut, "singbox", { mode: "full" });
  assert.deepEqual(sbNoMutRes.errors, []);
  assert.equal(sbNode.tag, undefined);
  assert.equal(sbNode._subId, "s1");

  const xrNode = { protocol: "vless", tag: "N-XR", settings: { vnext: [] }, _subId: "s1" };
  const xrNoMut = createPreset("xray", "simple");
  xrNoMut.outbound.muxEnabled = true;
  xrNoMut.nodes = [xrNode];
  const xrNoMutRes = compile(xrNoMut, "xray", { mode: "full" });
  assert.deepEqual(xrNoMutRes.errors, []);
  assert.equal(xrNode.mux, undefined);
  assert.equal(xrNode._subId, "s1");
  assert.equal(xrNoMutRes.config.outbounds.find((o) => o.tag === "N-XR").mux.enabled, true);
});

test("Xray node ordering, toggling, commenting, validation, secret stripping, and structured editing helpers", () => {
  // 1. applyNodeOrder handles reorder, unlisted new nodes, and duplicate tags safely
  const ordered = applyNodeOrder(
    [{ tag: "A" }, { tag: "B" }, { tag: "C" }, { tag: "D" }],
    ["C", "A"],
  );
  assert.deepEqual(ordered.map((n) => n.tag), ["C", "A", "B", "D"]);
  const dupOrdered = applyNodeOrder(
    [{ tag: "X", v: 1 }, { tag: "Y" }, { tag: "X", v: 2 }],
    ["X", "X", "Y"],
  );
  assert.deepEqual(dupOrdered, [{ tag: "X", v: 1 }, { tag: "X", v: 2 }, { tag: "Y" }]);

  // 2. Xray compilation respects nodeOrder and entryEnabled["nodes:<tag>"], comments out disabled nodes in full mode only
  const xr = createPreset("xray", "simple");
  xr.nodes = [
    { tag: "HK-1", protocol: "vless", settings: { address: "hk.example", port: 443, id: "u1", encryption: "none" } },
    { tag: "JP-1", protocol: "trojan", settings: { address: "jp.example", port: 443, password: "pw" } },
    { tag: "US-1", protocol: "shadowsocks", settings: { address: "us.example", port: 8388, method: "aes-128-gcm", password: "pw2" } },
  ];
  xr.nodeOrder = ["US-1", "JP-1", "HK-1"];
  xr.entryEnabled[entryStateKey("nodes", xr.nodes[2], 2)] = false; // disable US-1

  const fullRes = compile(xr, "xray", { mode: "full" });
  assert.deepEqual(fullRes.errors, []);
  const proxyTags = fullRes.config.outbounds
    .filter((o) => !["DIRECT", "REJECT", "dns-out"].includes(o.tag))
    .map((o) => o.tag);
  assert.deepEqual(proxyTags, ["JP-1", "HK-1"]);
  // Disabled US-1 appears commented in JSONC preview
  assert.match(fullRes.text, /\/\/\s*\{\n\s*\/\/\s*"tag":\s*"US-1"/);
  // Template mode emits neither active nor commented proxy nodes
  const tplRes = compile(xr, "xray", { mode: "template" });
  assert.deepEqual(tplRes.errors, []);
  assert.doesNotMatch(tplRes.text, /US-1|JP-1|HK-1/);

  // 3. section-sync rules respects nodeOrder and disabled first node when mapping PROXY
  const xrRules = extractConfigSection(fullRes, "xray", "rules");
  const syncedRules = syncSectionToConfig("xray", "rules", xrRules.text, xr, [], { mode: "full" });
  assert.deepEqual(syncedRules.errors, []);
  assert.equal(syncedRules.config.final, "PROXY");

  // 4. validateXray rejects empty tag, reserved tag, or non-proxy protocol on section "groups"
  const badTag = createPreset("xray", "simple");
  badTag.nodes = [{ tag: "", protocol: "vless", settings: { address: "a.test", port: 443 } }];
  const badTagRes = compile(badTag, "xray", { mode: "full" });
  assert.ok(badTagRes.errorDetails.some((d) => d.section === "groups"));

  const reservedTag = createPreset("xray", "simple");
  reservedTag.nodes = [{ tag: "DIRECT", protocol: "vless", settings: { address: "a.test", port: 443 } }];
  const reservedRes = compile(reservedTag, "xray", { mode: "full" });
  assert.ok(reservedRes.errorDetails.some((d) => d.section === "groups"));

  const nonProxy = createPreset("xray", "simple");
  nonProxy.nodes = [{ tag: "N1", protocol: "freedom", settings: {} }];
  const nonProxyRes = compile(nonProxy, "xray", { mode: "full" });
  assert.ok(nonProxyRes.errorDetails.some((d) => d.section === "groups"));

  // 5. stripSecrets & validateProject strip nodeOrder and nodes:* entryEnabled keys so node tags never leak
  const proj = newProject();
  proj.clients.xray = xr;
  const stripped = stripSecrets(proj);
  assert.equal(stripped.clients.xray.nodeOrder, undefined);
  assert.equal(stripped.clients.xray.entryEnabled["nodes:US-1"], undefined);
  const validated = validateProject(proj);
  assert.equal(validated.clients.xray.nodeOrder, undefined);
  assert.equal(validated.clients.xray.entryEnabled["nodes:US-1"], undefined);

  // 6. xray-node.js structured patcher preserves both flat v26 and legacy vnext/servers shapes + extra native fields
  const legacyVless = {
    tag: "Legacy-VLESS",
    protocol: "vless",
    settings: {
      vnext: [{ address: "1.2.3.4", port: 443, users: [{ id: "old-uuid", encryption: "none", flow: "xtls-rprx-vision" }] }],
    },
    streamSettings: {
      network: "xhttp",
      security: "reality",
      xhttpSettings: { path: "/old", mode: "auto", xmux: { maxConcurrency: "16" } },
      realitySettings: { serverName: "sni.example", publicKey: "pk-legacy", shortId: "ab", fingerprint: "chrome" },
      sockopt: { mark: 255 },
    },
    _subIds: ["sub-1"],
  };
  assert.equal(xrayNodeTypeBadge(legacyVless), "vless");
  assert.equal(xrayNodePreview(legacyVless), "1.2.3.4:443 · xhttp · reality");
  const fields = readXrayNodeFields(legacyVless);
  assert.equal(fields.uuid, "old-uuid");
  assert.equal(fields.realityPublicKey, "pk-legacy");

  let edited = patchXrayNode(legacyVless, "address", "2001:db8::1");
  edited = patchXrayNode(edited, "uuid", "new-uuid");
  edited = patchXrayNode(edited, "xhttpPath", "/new");
  edited = patchXrayNode(edited, "realityPublicKey", "pk-updated");
  edited = patchXrayNode(edited, "dialerProxy", "Relay-1");
  assert.equal(edited.settings.vnext[0].address, "2001:db8::1");
  assert.equal(edited.settings.vnext[0].users[0].id, "new-uuid");
  assert.equal(edited.streamSettings.xhttpSettings.path, "/new");
  assert.deepEqual(edited.streamSettings.xhttpSettings.xmux, { maxConcurrency: "16" });
  assert.equal(edited.streamSettings.realitySettings.publicKey, "pk-updated");
  assert.equal(edited.streamSettings.sockopt.mark, 255);
  assert.equal(edited.streamSettings.sockopt.dialerProxy, "Relay-1");
  assert.deepEqual(edited._subIds, ["sub-1"]);
  assert.equal(xrayNodePreview(edited), "[2001:db8::1]:443 · xhttp · reality");

  // Protocol switch preserves tag & address/port
  const switched = changeXrayNodeProtocol(newXrayProxyNode("MyNode", "vless"), "wireguard");
  assert.equal(switched.protocol, "wireguard");
  assert.equal(switched.tag, "MyNode");
  const switchedBack = changeXrayNodeProtocol(
    patchXrayNode(switched, "wgEndpoint", "wg.example:51820"),
    "trojan",
  );
  assert.equal(switchedBack.protocol, "trojan");
  assert.equal(switchedBack.settings.address, "wg.example");
  assert.equal(switchedBack.settings.port, 51820);

  // JSON serialize & parse guards non-proxy protocols and prototype pollution
  assert.doesNotMatch(serializeXrayNode(edited), /_subIds/);
  const parsedOk = parseEditedXrayNode('{ "tag": "J1", "protocol": "vless", "__proto__": { "polluted": true }, "settings": { "address": "a.test", "port": 443 } }');
  assert.equal(parsedOk.error, undefined);
  assert.equal(parsedOk.node.tag, "J1");
  assert.equal(Object.hasOwn(parsedOk.node, "__proto__"), false);
  const parsedBad = parseEditedXrayNode('{ "tag": "D", "protocol": "freedom" }');
  assert.ok(parsedBad.error);
});

test('sing-box-lx compiles root lx block, urltest balancer/hold, LX outbounds/AWG endpoints, trusttunnel inbound, DNS group, and VLESS encryption+xhttp', () => {
  const cfg = createPreset('singbox-lx', 'simple');
  cfg.lx = {
    ...cfg.lx,
    detourMode: 'custom',
    detourMtuAlign: 'clamp',
    detourStripMode: 'custom',
    detourStripTlsFragment: 'true',
    detourStripTlsSpoof: 'false',
    detourExceptOutbounds: '🟢 DIRECT',
    sniffGuardEnabled: true,
    sniffGuardSniMismatch: 'true',
    sniffGuardOutboundTypes: 'vless\ntrojan',
    sniffGuardDetourType: 'wireguard=clean\nsocks=suspect',
    sniffGuardOverride: true,
    sniffGuardTlsMethod: 'fragment',
    sniffGuardTlsDelay: '10ms',
    sniffGuardTlsPersist: true,
    sniffGuardQuicMethod: 'fragment',
    sniffGuardQuicDelay: '5ms',
    sniffGuardQuicPersist: false,
    masqueIdleTimeout: '5m',
    trusttunnelIdleTimeout: '10m',
    wgConnectedSocket: true,
    wgReadDatagramCount: 32,
    wgSendByMtu: false,
    wgIdleEnabled: true,
    wgIdleSuspend: '2m',
    wgIdleSuspendReachable: '5m',
    wgIdleTeardown: '10m',
    wgIdleLazyBuild: true,
    wgIdleBuildMax: 4,
    wgIdleBuildOverflow: 'evict_lru',
  };
  const dnsTags = cfg.dns.servers.filter((s) => s.type !== 'fakeip').slice(0, 2).map((s) => s.tag);
  cfg.dns.servers.push(
    { id: 'dns-hosts-1', tag: 'dns-hosts', type: 'hosts', predefined: 'example.com=1.2.3.4' },
    {
      id: 'dns-grp-1',
      tag: 'dns-group',
      type: 'group',
      groupServers: dnsTags,
      groupMode: 'race',
      errorTtl: '30s',
      winTtl: '5m',
      groupHosts: ['dns-hosts'],
    },
  );
  cfg.inbounds.push({
    ...newSingboxInbound('trusttunnel', 1),
    tag: 'tt-in',
    listen: '::',
    port: 8443,
    username: 'alice',
    password: 'tt-in-secret',
    network: 'tcp',
    quicCongestionControl: 'bbr',
    tlsServerName: 'tt.example.com',
    tlsCertPath: '/etc/ssl/cert.pem',
    tlsKeyPath: '/etc/ssl/key.pem',
  });
  cfg.groups.push(
    {
      id: 'lx-vless',
      name: 'VLESS-XHTTP',
      type: 'vless',
      server: 'vless.example.com',
      serverPort: 443,
      uuid: '11111111-1111-1111-1111-111111111111',
      encryption: 'mlkem768x25519plus.native.0rtt.pub',
      transportType: 'xhttp',
      xhttpMode: 'packet-up',
      xhttpHost: 'cdn.example.com',
      xhttpPath: '/xhttp',
      xhttpPaddingBytes: '100-300',
      xhttpNoGrpcHeader: true,
    },
    {
      id: 'lx-masque',
      name: 'CF-MASQUE',
      type: 'masque',
      profile: 'cloudflare',
      vhttp: 'h3',
      server: '162.159.192.1',
      serverPort: 443,
      privateKey: 'masque-priv-key',
      publicKey: 'masque-pub-key',
      ip: '172.16.0.2',
      ipv6: '2606:4700:110::2',
      mtu: 1280,
      idleTimeout: '3m',
      keepAlivePeriod: '25s',
      networkList: 'udp\ntcp',
      tlsServerName: 'consumer-masque.cloudflareclient.com',
      tlsFragment: true,
    },
    {
      id: 'lx-tt',
      name: 'TT-Out',
      type: 'trusttunnel',
      server: 'tt.example.com',
      serverPort: 443,
      username: 'bob',
      password: 'tt-out-secret',
      quic: true,
      quicCongestionControl: 'bbr',
      healthCheck: true,
      idleTimeout: '2m',
      tlsEnabled: true,
      tlsServerName: 'tt.example.com',
      tlsAlpn: 'h3',
    },
    {
      id: 'lx-wg',
      name: 'AWG-Node',
      type: 'wireguard',
      server: '198.51.100.10',
      serverPort: 51820,
      mtu: 1280,
      address: '10.66.0.2/32\nfd00::2/128',
      privateKey: 'wg-priv-key',
      publicKey: 'wg-peer-pub',
      preSharedKey: 'wg-psk',
      allowedIps: '0.0.0.0/0\n::/0',
      persistentKeepalive: 25,
      jc: 4,
      jmin: 40,
      jmax: 70,
      s1: 16,
      s2: 24,
      s3: 16,
      s4: 20,
      h1: '100-200',
      h2: 2001,
      h3: 3001,
      h4: 4001,
      i1: '<b 0xc700000001><r 16>',
      headerProtectionKey: 'hp-secret-key',
      randomTrailers: true,
      disableCookies: true,
    },
    {
      id: 'lx-impair',
      name: 'Impair-Lab',
      type: 'impair',
      impairProfile: 'custom',
      impairRate: '10Mbps',
      impairQueue: '64KB',
      impairDelay: '40ms',
      impairJitter: '10ms',
      impairLoss: '0.02',
      impairLossBurst: '2',
      impairSeed: 42,
      impairStart: '5s',
    },
    {
      id: 'lx-chain',
      name: 'Dual-Hop',
      type: 'chain',
      members: ['CF-MASQUE', 'VLESS-XHTTP'],
      rewrite: '{"tls":{"server_name":"hop.example.com"}}',
      interruptExistConnections: true,
    },
    {
      id: 'lx-bal',
      name: 'LX-Balancer',
      type: 'url-test',
      urltestMode: 'balancer',
      members: ['VLESS-XHTTP', 'TT-Out', 'AWG-Node'],
      balancerPool: 2,
      balancerPoolTolerance: 30,
      balancerStickyHash: ['process', 'domain'],
    },
    {
      id: 'lx-hold',
      name: 'LX-Hold',
      type: 'url-test',
      members: ['VLESS-XHTTP', 'TT-Out'],
      toleranceHold: true,
    },
  );
  cfg.rules.push({
    ...newRule(),
    id: 'lx-sniff-lan',
    type: 'domain',
    values: 'lan.example',
    action: 'sniff',
    sniffer: ['mdns', 'ssdp'],
    policy: 'DIRECT',
  });

  const res = compile(cfg, 'singbox-lx', { mode: 'template' });
  assert.deepEqual(res.errors, []);
  // Mobile-AAR-only warning for wg.idle
  assert.ok(res.warnings.some((w) => /wg\.idle|Android/i.test(w)));

  const out = res.config;
  assert.deepEqual(out.lx.detour, {
    mtu_align: 'clamp',
    strip: { filters: { tls: { fragment: true, spoof: false } } },
    except_outbounds: ['🟢 DIRECT'],
  });
  assert.deepEqual(out.lx.sniff_guard, {
    nodes: { sni_mismatch: true, outbound_type: ['vless', 'trojan'] },
    detour_type: { wireguard: 'clean', socks: 'suspect' },
    override: true,
    tls: { method: 'fragment', delay: '10ms', persist: true },
    quic: { method: 'fragment', delay: '5ms' },
  });
  assert.deepEqual(out.lx.masque, { idle_timeout: '5m' });
  assert.deepEqual(out.lx.trusttunnel, { idle_timeout: '10m' });
  assert.deepEqual(out.lx.wg, {
    idle: {
      suspend: '2m',
      suspend_reachable: '5m',
      teardown: '10m',
      lazy_build: true,
      build_max: 4,
      build_overflow: 'evict_lru',
    },
    buffers: { read_datagram_count: 32, send_by_mtu: false },
    connected_socket: true,
  });

  // DNS group server without dialer
  const dnsGrp = out.dns.servers.find((s) => s.tag === 'dns-group');
  assert.deepEqual(dnsGrp, {
    type: 'group',
    tag: 'dns-group',
    servers: dnsTags,
    mode: 'race',
    error_ttl: '30s',
    win_ttl: '5m',
    hosts: ['dns-hosts'],
  });

  // TrustTunnel inbound
  const ttIn = out.inbounds.find((i) => i.tag === 'tt-in');
  assert.equal(ttIn.type, 'trusttunnel');
  assert.deepEqual(ttIn.users, [{ username: 'alice', password: 'tt-in-secret' }]);
  assert.equal(ttIn.quic_congestion_control, 'bbr');
  assert.equal(ttIn.tls.certificate_path, '/etc/ssl/cert.pem');

  // WireGuard AWG placed in endpoints[], NOT outbounds[]
  assert.equal(out.outbounds.some((o) => o.tag === 'AWG-Node'), false);
  const wgEp = out.endpoints.find((e) => e.tag === 'AWG-Node');
  assert.ok(wgEp);
  assert.equal(wgEp.jc, 4);
  assert.equal(wgEp.h1, '100-200');
  assert.equal(wgEp.h2, 2001);
  assert.equal(wgEp.i1, '<b 0xc700000001><r 16>');
  assert.equal(wgEp.header_protection_key, 'hp-secret-key');
  assert.equal(wgEp.random_trailers, true);
  assert.equal(wgEp.peers[0].address, '198.51.100.10');

  // VLESS encryption + xhttp
  const vlessOut = out.outbounds.find((o) => o.tag === 'VLESS-XHTTP');
  assert.equal(vlessOut.encryption, 'mlkem768x25519plus.native.0rtt.pub');
  assert.deepEqual(vlessOut.transport, {
    type: 'xhttp',
    mode: 'packet-up',
    host: 'cdn.example.com',
    path: '/xhttp',
    x_padding_bytes: '100-300',
    no_grpc_header: true,
  });

  // MASQUE, TrustTunnel, Impair, Chain, Balancer, Hold
  const masqueOut = out.outbounds.find((o) => o.tag === 'CF-MASQUE');
  assert.equal(masqueOut.profile, 'cloudflare');
  assert.equal(masqueOut.ip, '172.16.0.2');
  assert.equal(masqueOut.mtu, 1280);
  const ttOut = out.outbounds.find((o) => o.tag === 'TT-Out');
  assert.equal(ttOut.quic, true);
  assert.equal(ttOut.health_check, true);
  const impairOut = out.outbounds.find((o) => o.tag === 'Impair-Lab');
  assert.equal('server' in impairOut, false);
  assert.equal(impairOut.link_params.loss, 0.02);
  assert.equal(impairOut.seed, 42);
  const chainOut = out.outbounds.find((o) => o.tag === 'Dual-Hop');
  assert.deepEqual(chainOut.outbounds, ['CF-MASQUE', 'VLESS-XHTTP']);
  assert.deepEqual(chainOut.rewrite, { tls: { server_name: 'hop.example.com' } });
  const balOut = out.outbounds.find((o) => o.tag === 'LX-Balancer');
  assert.equal(balOut.mode, 'balancer');
  assert.deepEqual(balOut.balancer, { pool: 2, pool_tolerance: 30, sticky_hash: ['process', 'domain'] });
  const holdOut = out.outbounds.find((o) => o.tag === 'LX-Hold');
  assert.equal(holdOut.tolerance, false);

  // Published artifact validation accepts lx for singbox-lx, rejects lx-only for vanilla singbox, and still enforces 1.15 invariants
  validatePublishedArtifact('singbox-lx', res.text);
  validatePublishedArtifact('singbox-lx', JSON.stringify({ lx: { detour: false } }));
  assert.throws(() => validatePublishedArtifact('singbox', JSON.stringify({ lx: { detour: false } })));
  assert.throws(() => validatePublishedArtifact('singbox-lx', JSON.stringify({ outbounds: [{ type: 'block', tag: 'b' }] })));

  // Vanilla singbox ignores lx block even if present on config
  const vanillaRes = compile({ ...createPreset('singbox', 'simple'), lx: cfg.lx }, 'singbox', { mode: 'template' });
  assert.deepEqual(vanillaRes.errors, []);
  assert.equal('lx' in vanillaRes.config, false);
});

test('sing-box-lx validation catches chain cycles, MASQUE/TrustTunnel/AWG constraints, and lx.wg errors', () => {
  const cfg = createPreset('singbox-lx', 'simple');
  cfg.lx.wgReadDatagramCount = 256;
  cfg.lx.wgIdleEnabled = true;
  cfg.lx.wgIdleSuspend = '';
  cfg.lx.wgIdleSuspendReachable = '5m';
  cfg.dns.servers.push({ id: 'g-empty', tag: 'empty-grp', type: 'group', groupServers: [] });
  cfg.groups.push(
    { id: 'c1', name: 'CycleA', type: 'chain', members: ['CycleB', '🟢 DIRECT'] },
    { id: 'c2', name: 'CycleB', type: 'chain', members: ['CycleA', '🟢 DIRECT'] },
    { id: 'm1', name: 'BadMasque', type: 'masque', profile: 'standard', server: 'm.example', serverPort: 443, mtu: 200 },
    { id: 't1', name: 'BadTT', type: 'trusttunnel', server: 't.example', serverPort: 443, username: 'u', password: '', quic: true, tlsUtlsFingerprint: 'chrome' },
    { id: 'w1', name: 'BadAWG', type: 'wireguard', server: '198.51.100.1', serverPort: 51820, i1: '<r 8>', awgId: 'custom', awgIp: 'quic', headerProtectionKey: 'key', s1: 8, s2: 12, s3: 12, s4: 12 },
  );
  cfg.inbounds.push({
    ...newSingboxInbound('trusttunnel', 1),
    tag: 'bad-tt-in',
    username: '',
    password: '',
  });
  const res = compile(cfg, 'singbox-lx', { mode: 'template' });
  const joined = res.errors.join('\n');
  assert.match(joined, /read_datagram_count/);
  assert.match(joined, /suspend_reachable/);
  assert.match(joined, /empty-grp/);
  assert.match(joined, /循环|cycle/i);
  assert.match(joined, /BadMasque.*MTU|MTU/i);
  assert.match(joined, /BadMasque.*uri|uri/i);
  assert.match(joined, /BadTT.*uTLS|uTLS/i);
  assert.match(joined, /BadTT.*password|密码/i);
  assert.match(joined, /BadAWG.*i1/);
  assert.match(joined, /BadAWG.*header_protection_key|s1/);
  assert.match(joined, /bad-tt-in/);
});

test('sing-box-lx strips sensitive AWG/MASQUE/TrustTunnel/rewrite keys and validates legacy projects without singbox-lx', () => {
  const project = newProject();
  const lx = project.clients['singbox-lx'];
  lx.groups.push(
    { id: 'w1', name: 'AWG', type: 'wireguard', privateKey: 'priv-wg', preSharedKey: 'psk-wg', headerProtectionKey: 'hpk-wg', publicKey: 'pub-wg' },
    { id: 'm1', name: 'Masque', type: 'masque', privateKey: 'priv-m', publicKey: 'pub-m' },
    { id: 't1', name: 'TT', type: 'trusttunnel', username: 'u', password: 'pw' },
    { id: 'c1', name: 'Ch', type: 'chain', members: ['AWG', 'TT'], rewrite: '{"password":"secret-rw"}' },
  );
  lx.inbounds.push({
    ...newSingboxInbound('trusttunnel', 1),
    tag: 'tt-in',
    username: 'in-user',
    password: 'in-pass',
  });

  const stripped = stripSecrets(project).clients['singbox-lx'];
  const sWg = stripped.groups.find((g) => g.name === 'AWG');
  assert.equal(sWg.privateKey, '');
  assert.equal(sWg.preSharedKey, '');
  assert.equal(sWg.headerProtectionKey, '');
  assert.equal(sWg.publicKey, 'pub-wg');
  assert.equal(stripped.groups.find((g) => g.name === 'Masque').privateKey, '');
  assert.equal(stripped.groups.find((g) => g.name === 'TT').password, '');
  assert.equal(stripped.groups.find((g) => g.name === 'Ch').rewrite, '');
  assert.equal(stripped.inbounds.find((i) => i.tag === 'tt-in').password, '');

  // Legacy project missing clients["singbox-lx"] and having defaultClient: "singbox-lx"
  const legacy = JSON.parse(JSON.stringify(project));
  delete legacy.clients['singbox-lx'];
  legacy.preferences = { ...(legacy.preferences || {}), defaultClient: 'singbox-lx' };
  const migrated = validateProject(legacy);
  assert.ok(migrated.clients['singbox-lx']);
  assert.ok(migrated.clients['singbox-lx'].lx);
  assert.equal(migrated.preferences.defaultClient, 'singbox');
});

test('ruleSources canonical ordering, disabling comments, custom extensionless URLs, Shadowrocket source toggle, and secret redaction', async () => {
  const { parseMitmRemoteEntry, formatMitmRemoteEntry, extractIniFragmentMeta } = await import('../src/utils/mitm-entry.js');

  // 1. Clash ruleSources: custom extensionless URL + order + disable cascades to rules & DNS comments
  const clash = createPreset('clash', 'simple');
  clash.ruleSources = [
    {
      id: 'rs-custom',
      tag: 'Custom-API',
      name: 'Custom-API',
      path: 'api/rules',
      ext: '',
      url: 'https://rules.example.com/api/rules?type=domain',
      behavior: 'domain',
      format: 'text',
      interval: 3600,
    },
    {
      id: 'rs-off',
      tag: 'Disabled-Set',
      name: 'Disabled-Set',
      path: 'disabled.yaml',
      ext: 'yaml',
      url: 'https://rules.example.com/disabled.yaml',
      behavior: 'classical',
      enabled: false,
    },
  ];
  clash.rules.unshift(
    {
      ...newRule(),
      id: 'r-custom',
      type: 'ruleset',
      name: 'Custom-API',
      policy: 'DIRECT',
      sources: [{ tag: 'Custom-API', name: 'Custom-API', path: 'api/rules', ext: '', url: 'https://rules.example.com/api/rules?type=domain' }],
    },
    {
      ...newRule(),
      id: 'r-disabled',
      type: 'ruleset',
      name: 'Disabled-Set',
      policy: 'DIRECT',
      sources: [{ tag: 'Disabled-Set', name: 'Disabled-Set', path: 'disabled.yaml', ext: 'yaml', url: 'https://rules.example.com/disabled.yaml' }],
    },
  );
  clash.dns.fakeFilter = 'rule-set:Disabled-Set\n+.lan';
  const clashRes = compile(clash, 'clash', { mode: 'template' });
  assert.deepEqual(clashRes.errors, []);
  const providerKeys = Object.keys(clashRes.config['rule-providers']);
  assert.equal(providerKeys[0], 'Custom-API');
  assert.equal(clashRes.config['rule-providers']['Custom-API'].path, './rules/Custom-API.list');
  assert.equal(clashRes.config['rule-providers']['Custom-API'].interval, 3600);
  assert.equal(clashRes.config['rule-providers']['Disabled-Set'], undefined);
  assert.match(clashRes.text, /# Disabled-Set:/);
  assert.match(clashRes.text, /# - RULE-SET,Disabled-Set,DIRECT/);
  assert.ok(!clashRes.config.dns['fake-ip-filter'].includes('rule-set:Disabled-Set'));

  // 2. sing-box ruleSources: custom URL, order, per-source updateInterval/downloadDetour, disable comments
  const sb = createPreset('singbox', 'simple');
  sb.ruleSources = [
    {
      id: 'sb-1',
      tag: 'Custom-SB',
      name: 'Custom-SB',
      path: 'custom',
      ext: '',
      url: 'https://rules.example.com/singbox/custom?v=1',
      format: 'binary',
      updateInterval: '12h',
      downloadDetour: '🟢 DIRECT',
    },
    {
      id: 'sb-2',
      tag: 'Off-SB',
      name: 'Off-SB',
      path: 'off.srs',
      ext: 'srs',
      url: 'https://rules.example.com/off.srs',
      enabled: false,
    },
  ];
  sb.dns.rules.unshift({
    id: 'dns-rs-off',
    type: 'rule_set',
    values: 'Off-SB',
    server: sb.dns.final,
    action: '',
  });
  const sbRes = compile(sb, 'singbox', { mode: 'template' });
  assert.deepEqual(sbRes.errors, []);
  assert.equal(sbRes.config.route.rule_set[0].tag, 'Custom-SB');
  assert.equal(sbRes.config.route.rule_set[0].update_interval, '12h');
  assert.equal(sbRes.config.route.rule_set[0].http_client.detour, '🟢 DIRECT');
  assert.ok(!sbRes.config.route.rule_set.some((rs) => rs.tag === 'Off-SB'));
  assert.match(sbRes.text, /\/\/.*"tag": "Off-SB"/);

  // 3. Shadowrocket multi-source rule source.enabled=false comments out only disabled source
  const sr = createPreset('shadowrocket', 'simple');
  sr.rules.unshift({
    ...newRule(),
    id: 'sr-rs',
    type: 'ruleset',
    name: 'Mixed',
    policy: 'DIRECT',
    sources: [
      { tag: 'On', name: 'On', path: 'on.list', ext: 'list', url: 'https://rules.example.com/on.list' },
      { tag: 'Off', name: 'Off', path: 'off.list', ext: 'list', url: 'https://rules.example.com/off.list', enabled: false },
    ],
  });
  const srRes = compile(sr, 'shadowrocket', { mode: 'template' });
  assert.deepEqual(srRes.errors, []);
  assert.match(srRes.text, /^RULE-SET,https:\/\/rules\.example\.com\/on\.list,DIRECT$/m);
  assert.match(srRes.text, /^# RULE-SET,https:\/\/rules\.example\.com\/off\.list,DIRECT$/m);

  // 4. stripSecrets redacts sensitive custom ruleset URLs & imgUrl in both ruleSources and rules[].sources
  const secretProj = newProject();
  secretProj.clients.clash.ruleSources = [
    { id: 's1', tag: 'Priv', name: 'Priv', path: 'p.list', ext: 'list', url: 'https://private.example/p.list?token=abc123' },
    { id: 's2', tag: 'Pub', name: 'Pub', path: 'pub.list', ext: 'list', url: 'https://public.example/pub.list?v=2' },
  ];
  secretProj.clients.loon.rules.push({
    ...newRule(),
    type: 'ruleset',
    policy: 'DIRECT',
    sources: [{ tag: 'PrivLoon', url: 'https://private.example/l.list?api_key=xyz', imgUrl: 'https://img.example/i.png?secret=1' }],
  });
  const cleaned = stripSecrets(secretProj);
  assert.equal(cleaned.clients.clash.ruleSources[0].url, '');
  assert.equal(cleaned.clients.clash.ruleSources[1].url, 'https://public.example/pub.list?v=2');
  const cleanedLoonSrc = cleaned.clients.loon.rules.at(-1).sources[0];
  assert.equal(cleanedLoonSrc.url, '');
  assert.equal(cleanedLoonSrc.imgUrl, '');

  // 5. mitm-entry.js round-trips Loon, Quantumult X, Shadowrocket remote modules and falls back on multi-line
  const loonRaw = '[Plugin]\nhttp://script.hub/file/_start_/https://ddgksf2013.top/rewrite/StartUpAds.conf/_end_/StartUpAds.plugin?type=qx-rewrite&target=loon-plugin, policy=PROXY, tag=墨鱼去开屏, enabled=true';
  const loonParsed = parseMitmRemoteEntry(loonRaw, 'loon');
  assert.equal(loonParsed.section, 'Plugin');
  assert.equal(loonParsed.policy, 'PROXY');
  assert.equal(loonParsed.tag, '墨鱼去开屏');
  assert.equal(loonParsed.enabledParam, 'true');
  assert.equal(formatMitmRemoteEntry(loonParsed, 'loon'), loonRaw);

  const qxRaw = '[rewrite_remote]\nhttps://custom.example/rw.conf, tag=CustomRW, update-interval=86400, opt-parser=false, enabled=true';
  const qxParsed = parseMitmRemoteEntry(qxRaw, 'quantumultx');
  assert.equal(qxParsed.section, 'rewrite_remote');
  assert.equal(qxParsed.optParser, 'false');
  assert.equal(qxParsed.updateInterval, '86400');
  assert.equal(formatMitmRemoteEntry(qxParsed, 'quantumultx'), qxRaw);

  const srRaw = '[Module]\nhttps://custom.example/demo.sgmodule';
  const srParsed = parseMitmRemoteEntry(srRaw, 'shadowrocket');
  assert.equal(srParsed.section, 'Module');
  assert.equal(srParsed.url, 'https://custom.example/demo.sgmodule');
  assert.equal(formatMitmRemoteEntry(srParsed, 'shadowrocket'), srRaw);

  assert.equal(parseMitmRemoteEntry('[Plugin]\nhttps://a.example/1.plugin\nhttps://a.example/2.plugin', 'loon'), null);
  assert.equal(parseMitmRemoteEntry('[Rewrite]\n^https://a.com/ - reject', 'loon'), null);
  assert.deepEqual(extractIniFragmentMeta('[Rewrite]\n# comment\n^https://a.com/ - reject'), {
    section: 'Rewrite',
    firstLine: '^https://a.com/ - reject',
    lineCount: 1,
  });
});
