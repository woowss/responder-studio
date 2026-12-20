import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/server/config.js';
import { createAppServer } from '../src/server/index.js';
import { isPrivateOrForbiddenIp, validateAndPinUpstreamUrl } from '../src/server/ssrf.js';
import { aiInput, validateAiTaskResponse } from '../src/shared/ai-schema.js';
import { redactSecrets } from '../src/shared/redact.js';

describe('AI schema validation & secret redaction', () => {
  it('returns a single-question review and accepts only grounded, formula-preserving wording', () => {
    const q={id:'1',type:1 as const,content:'根据 $f(x)=x^2$，求其值。',answer:'1'};
    const req={task:'review_and_polish' as const,params:{items:[q]}};
    const issues=[{id:'1',field:'content',evidence:'求其值',message:'应明确变量取值。',severity:'warning'}];
    const parse=(text:string)=>validateAiTaskResponse(req,JSON.stringify({issues,polish:{text,flags:[]}}));
    expect(parse('已知 $f(x)=x^2$，求其值。')).toMatchObject({task:'review_and_polish',issues,polish:{text:'已知 $f(x)=x^2$，求其值。'}});
    expect(parse('已知 $g(x)=x^2$，求其值。')).toMatchObject({issues,polish:null});
    expect(validateAiTaskResponse({...req,params:{items:[{...q,answer:''}]}},JSON.stringify({issues,polish:{text:q.content,flags:[]}}))).toMatchObject({issues,polish:null});
    expect(()=>aiInput({...req,params:{items:[q,{...q,id:'2'}]}})).toThrow();
  });

  it('extracts only factual clue evidence from author-supplied source into missing slots', () => {
    const q={id:'1',type:2 as const,content:'猜城市',answer:'成都',info:['已有线索','','','']};
    const req={task:'suggest_clues' as const,params:{items:[q],source:'作者提供：四川省省会。成都有遗址。'}};
    const parse=(suggestions:unknown[])=>validateAiTaskResponse(req,JSON.stringify({suggestions}));
    expect(parse([{slot:2,text:'四川省省会。',evidence:'四川省省会。'}])).toMatchObject({suggestions:[{slot:2}]});
    for (const wrong of [
      {slot:0,text:'四川省省会。',evidence:'四川省省会。'},
      {slot:2,text:'成都有遗址。',evidence:'成都有遗址。'},
      {slot:2,text:'虚构身份',evidence:'四川省省会。'},
      {slot:2,text:'虚构身份',evidence:'虚构身份'},
    ]) expect(()=>parse([wrong])).toThrow();
    expect(()=>aiInput({...req,params:{...req.params,source:''}})).toThrow();
  });
  it('keeps numbers and limiting or negative words when proposing a stem polish', () => {
    const q={id:'1',type:1 as const,content:'以下不低于 12 公斤的选项是什么？',answer:'苹果'};
    const req={task:'polish_stem' as const,params:{items:[q]}};
    const parse=(text:string,flags:unknown[]=[])=>validateAiTaskResponse(req,JSON.stringify({text,flags}));
    expect(parse('哪个选项不低于 12 公斤？',[{evidence:'不低于',message:'保留比较关系'}])).toMatchObject({task:'polish_stem'});
    for(const t of ['哪个选项低于 12 公斤？','哪个选项不低于 13 公斤？','哪个选项不低于 12 克？',''])expect(()=>parse(t)).toThrow();
    expect(()=>parse(q.content,[{evidence:'凭空证据',message:'问题'}])).toThrow();
  });

  it('allows suggestions only for eligible blank distractors and rejects authored, duplicate, or media slots', () => {
    const q = {id:'1',type:0 as const,content:'角度是多少？',answer:'B',options:['90°','180°','','']};
    const req = {task:'suggest_distractors' as const,params:{items:[q],blockedSlots:[3]}};
    const result = (suggestions:unknown[]) => validateAiTaskResponse(req,JSON.stringify({suggestions}));
    expect(result([{slot:2,text:'270°'}])).toMatchObject({task:'suggest_distractors',suggestions:[{slot:2,text:'270°'}]});
    expect(result([])).toMatchObject({suggestions:[]});
    for (const suggestions of [
      [{slot:0,text:'70°'}],[{slot:1,text:'70°'}],[{slot:3,text:'70°'}],[{slot:4,text:'70°'}],
      [{slot:2,text:'９０°'}],[{slot:2,text:'70°'},{slot:2,text:'60°'}],[{slot:2,text:'one\ntwo'}],
    ]) expect(()=>result(suggestions)).toThrow();
    for (const changed of [{answer:'B / D'},{content:' '},{options:['90°','','','']},{type:1 as const}]) {
      expect(()=>aiInput({...req,params:{...req.params,items:[{...q,...changed}]}})).toThrow();
    }
    const full = validateAiTaskResponse({...req,params:{items:[q]}},JSON.stringify({suggestions:[{slot:2,text:'270°'},{slot:3,text:'360°'}]}));
    expect(full).toMatchObject({suggestions:[{slot:2},{slot:3}]});
    expect(()=>validateAiTaskResponse({...req,params:{items:[q]}},JSON.stringify({suggestions:[{slot:2,text:'270°'},{slot:3,text:'２７０°'}]}))).toThrow();
  });

  it('copies only source text and refuses inferred answers and fabricated text', () => {
    const req = {task:'format_convert' as const,params:{source:'单位是？\nA. 欧姆\n答案：A'}};
    const question = {type:0,content:[[1,'单位是？']],options:[[[2,'欧姆']],null,null,null],answer:[[3,'A']]};
    expect(validateAiTaskResponse(req,JSON.stringify({questions:[question]}))).toMatchObject({
      candidates:[{answer:'A',options:['欧姆','','',''],missingFields:['选项 B','选项 C','选项 D']}],
    });
    expect(validateAiTaskResponse({...req,params:{source:'单位是？\nA. 欧姆'}},JSON.stringify({questions:[{...question,answer:[[2,'A']]}]}))).toMatchObject({candidates:[{answer:''}]});
    expect(()=>validateAiTaskResponse(req,JSON.stringify({questions:[{...question,content:[[1,'编造题干']]}]}))).toThrow();
    expect(()=>validateAiTaskResponse(req,'malformed')).toThrow();
    expect(()=>validateAiTaskResponse(req,JSON.stringify({questions:[{...question,options:[null,[[2,'欧姆']],null,null]}]}))).toThrow();
    expect(validateAiTaskResponse(req,JSON.stringify({questions:[question]}))).toMatchObject({unmappedLines:[]});
  });

  it('rejects fields from another numbered question and preserves numbered info clues',()=>{
    const bad = {questions:[{type:1,content:[[1,'甲是什么？']],answer:[[4,'乙答案']]}]};
    expect(()=>validateAiTaskResponse({task:'format_convert',params:{
      source:'1. 甲是什么？\n答案：甲答案\n2. 乙是什么？\n答案：乙答案',
    }},JSON.stringify(bad))).toThrow(/题号/);
    const info = {questions:[{type:2,content:[[1,'请猜地点']],info:[[[2,'在亚洲']],[[3,'有山']],[[4,'临海']],[[5,'是首都']]],answer:[[6,'东京']]}]};
    expect(validateAiTaskResponse({task:'format_convert',params:{
      source:'第1题：请猜地点\n1. 在亚洲\n2. 有山\n3. 临海\n4. 是首都\n答案：东京',
    }},JSON.stringify(info))).toMatchObject({candidates:[{answer:'东京',missingFields:[]}]});
  });

  it('suppresses only proven circled clue prefixes and matching section headings',()=>{
    const question = {type:2,content:[[2,'请猜地点']],info:[[[3,'在亚洲']],[[4,'有山']],[[5,'临海']],[[6,'是首都']]],answer:[[7,'东京']]};
    const source = '线索题\n第1题：请猜地点\n① 在亚洲\n② 有山\n③ 临海\n④ 是首都\n答案：东京';
    const req = {task:'format_convert' as const,params:{source}};
    expect(validateAiTaskResponse(req,JSON.stringify({questions:[question]}))).toMatchObject({unmappedLines:[]});
    expect(validateAiTaskResponse({...req,params:{source:source.replace('有山','有山 ③附注')}},JSON.stringify({questions:[question]}))).toMatchObject({unmappedLines:[4]});
    expect(validateAiTaskResponse({...req,params:{source:source.replace('线索题','选择题')}},JSON.stringify({questions:[question]}))).toMatchObject({unmappedLines:[1]});
    expect(validateAiTaskResponse({...req,params:{source:'线索题'}},JSON.stringify({questions:[]}))).toMatchObject({unmappedLines:[1]});
    expect(()=>validateAiTaskResponse({...req,params:{source:source.replace('② 有山','③ 有山')}},JSON.stringify({questions:[question]}))).toThrow();
    const fullWrongSlot = {...question,info:[[[4,'② 有山']],null,question.info[2],question.info[3]]};
    expect(()=>validateAiTaskResponse(req,JSON.stringify({questions:[fullWrongSlot]}))).toThrow();
    const fullMatchingSlot = {...question,info:[question.info[0],[[4,'② 有山']],question.info[2],question.info[3]]};
    expect(()=>validateAiTaskResponse(req,JSON.stringify({questions:[fullMatchingSlot]}))).toThrow();
    const literalInner = {...question,info:[question.info[0],[[4,'有山 ③级']],question.info[2],question.info[3]]};
    expect(validateAiTaskResponse({...req,params:{source:source.replace('有山','有山 ③级')}},JSON.stringify({questions:[literalInner]}))).toMatchObject({
      candidates:[{info:['在亚洲','有山 ③级','临海','是首都']}],unmappedLines:[],
    });
  });

  it('enforces bracketed option labels and exposes unconsumed source text',()=>{
    const source = 'Q1. 找选项？\n(A) 100 200\n（B） 上海 ad\nC. 南京\nD. 苏州\n答案：B';
    const req = {task:'format_convert' as const,params:{source}};
    const question = {type:0,content:[[1,'找选项？']], options:[[[2,'100']],[[3,'上海']],[[4,'南京']],[[5,'苏州']]],answer:[[6,'B']]};
    const convert = (q: unknown, text=source) => validateAiTaskResponse({...req,params:{source:text}},JSON.stringify({questions:[q]}));
    expect(convert(question)).toMatchObject({candidates:[{answer:'B',options:['100','上海','南京','苏州']}],unmappedLines:[2,3]});
    expect(convert(question,source.replace(' 200','').replace(' ad',''))).toMatchObject({unmappedLines:[]});
    expect(()=>convert({...question,options:[[[3,'上海']],null,question.options[2],question.options[3]]})).toThrow();
    expect(()=>convert({...question,options:[question.options[0],[[3,'（B） 上海']],question.options[2],question.options[3]]})).toThrow();
    const inline = 'Q1. 找选项？\n(A) 100 （B） 上海\nC. 南京\nD. 苏州\n答案：B';
    expect(convert({...question,options:[null,[[2,'上海']],[[3,'南京']],[[4,'苏州']]],answer:[[5,'B']]},inline)).toMatchObject({unmappedLines:[2]});
  });

  it('accepts a verified consecutive numbered clue run but cannot cross explicit question headings',()=>{
    const source = 'Q1. 请猜地点\n1. 它叫什么？\n2. 它在亚洲？\n3. 临海\n4. 是首都\n答案：东京';
    const question = {type:2,content:[[1,'请猜地点']],info:[[[2,'它叫什么？']],[[3,'它在亚洲？']],[[4,'临海']],[[5,'是首都']]],answer:[[6,'东京']]};
    const convert = (q: unknown, text=source) => validateAiTaskResponse({task:'format_convert',params:{source:text}},JSON.stringify({questions:[q]}));
    expect(convert(question)).toMatchObject({candidates:[{info:['它叫什么？','它在亚洲？','临海','是首都']}],unmappedLines:[]});
    expect(()=>convert(question,source.replace('2. 它在亚洲？','Q2. 它在亚洲？'))).toThrow(/题号/);
    expect(()=>convert({...question,info:[[[2,'它叫什么？']],null,null,null]})).toThrow(/题号/);
  });

  it('supports exact UTF-16 columns for text repeated in its own label',()=>{
    const source = 'Q1. 找选项？\nA. A\nB. 上海\nC. 南京\nD. 苏州\n答案：A';
    const question = {type:0,content:[[1,'找选项？']],options:[[[2,'A',3]],[[3,'上海']],[[4,'南京']],[[5,'苏州']]],answer:[[6,'A']]};
    const convert = (q: unknown) => validateAiTaskResponse({task:'format_convert',params:{source}},JSON.stringify({questions:[q]}));
    expect(convert(question)).toMatchObject({candidates:[{options:['A','上海','南京','苏州'],answer:'A'}],unmappedLines:[]});
    for(const pos of [[2,'A'],[2,'A',0],[2,'A',2],[2,'A',-1]]) {
      expect(()=>convert({...question,options:[[pos],...question.options.slice(1)]})).toThrow();
    }
  });

  it('requires grounded review evidence and abstains for incomplete ratings',()=>{
    const items = [{id:'q1',type:1 as const,content:'单位是什么？',answer:''}];
    const issue = {id:'q1',severity:'error',field:'content',evidence:'单位',message:'建议说明题型'};
    expect(validateAiTaskResponse({task:'review',params:{items}},JSON.stringify({issues:[issue]}))).toMatchObject({issues:[{severity:'warning'}]});
    expect(()=>validateAiTaskResponse({task:'review',params:{items}},JSON.stringify({issues:[{...issue,evidence:'虚构'}]}))).toThrow();
    expect(validateAiTaskResponse({task:'assess_difficulty',params:{items}},JSON.stringify({ratings:[{id:'q1',level:2,reason:'常见'}]}))).toMatchObject({ratings:[{id:'q1',level:null}]});
  });

  it('allows up to three distinct optional anchors per level and handles partial ratings', () => {
    const items = [{id:'q1',type:1 as const,content:'c',answer:'a'},{id:'q2',type:1 as const,content:'d',answer:'b'}];
    const req = {task:'assess_difficulty' as const,params:{items,anchors:[
      {level:1 as const,content:' A '},{level:1 as const,content:'B'},{level:1 as const,content:'C'},{level:3 as const,content:'D'},
    ]}};
    expect(aiInput(req).anchors?.map(x=>x.content)).toEqual(['A','B','C','D']);
    expect(()=>aiInput({...req,params:{...req.params,anchors:[...req.params.anchors,{level:1,content:'E'}]}})).toThrow();
    expect(()=>aiInput({...req,params:{...req.params,anchors:[...req.params.anchors,{level:3,content:' A'}]}})).toThrow();
    expect(validateAiTaskResponse(req,JSON.stringify({ratings:[{id:'q1',level:2,reason:'两步'}]}))).toMatchObject({
      ratings:[{id:'q1',level:2},{id:'q2',level:null}],
    });
  });

  it('redacts Bearer tokens, sk- keys, and explicit secrets', () => {
    const raw =
      'upstream failed Authorization: Bearer abc.def.ghi key=sk-1234567890abcdef custom=mySuperSecret99';
    const clean = redactSecrets(raw, ['mySuperSecret99']);
    expect(clean).not.toContain('abc.def.ghi');
    expect(clean).not.toContain('sk-1234567890abcdef');
    expect(clean).not.toContain('mySuperSecret99');
  });
});

describe('SSRF protection', () => {
  it('blocks private, loopback, metadata, ULA, and IPv4-mapped IPv6 addresses', async () => {
    const blockedIps = [
      '127.0.0.1',
      '127.255.255.1',
      '10.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '0.0.0.0',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrForbiddenIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }
    expect(isPrivateOrForbiddenIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrForbiddenIp('1.1.1.1')).toBe(false);

    // 默认拦截 HTTP
    await expect(
      validateAndPinUpstreamUrl('http://api.example.com/v1', {
        allowInsecureHttp: false,
        allowPrivate: false,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      }),
    ).rejects.toThrow(/https/);

    // 域名解析到内网 IP 时拦截
    await expect(
      validateAndPinUpstreamUrl('https://evil.example.com/v1', {
        allowInsecureHttp: false,
        allowPrivate: false,
        dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
    ).rejects.toThrow();

    // 自动补全 /chat/completions
    const ok = await validateAndPinUpstreamUrl('https://api.example.com/v1', {
      allowInsecureHttp: false,
      allowPrivate: false,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(ok.url.pathname).toBe('/v1/chat/completions');
    expect(ok.pinnedAddress).toBe('93.184.216.34');
  });
});

describe('HTTP server & mock OpenAI-compatible proxy', () => {
  let mockMode: 'ok' | 'malformed' | 'redirect' | 'leak' = 'ok';
  let mockServer: http.Server;
  let mockUrl = '';
  let appServer: http.Server;
  let appUrl = '';

  const SECRET_KEY = 'sk-mock-admin-secret-987654321';
  const ACCESS_CODE = 'team-pass-2026';

  beforeAll(async () => {
    mockServer = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (mockMode === 'redirect') {
          res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
          res.end();
          return;
        }
        if (mockMode === 'leak') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Invalid key Bearer ${SECRET_KEY}` }));
          return;
        }
        if (mockMode === 'malformed') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: 'Sure! Here is a quiz not in JSON.' } }],
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    questions: [{type:1,content:[[1,'国际单位制中电阻的单位是？']],answer:[[2,'欧姆']]}],
                  }),
                },
              },
            ],
          }),
        );
      });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const mockPort = (mockServer.address() as AddressInfo).port;
    mockUrl = `http://127.0.0.1:${mockPort}/v1`;

    const cfg = loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      AI_ENABLED: 'true',
      AI_BASE_URL: mockUrl,
      AI_MODEL: 'mock-model',
      AI_API_KEY: SECRET_KEY,
      ALLOW_INSECURE_HTTP: 'true',
      ALLOW_ADMIN_PRIVATE_URL: 'true',
      ALLOW_CLIENT_AI_CONFIG: 'true',
      SITE_ACCESS_CODE: ACCESS_CODE,
      AI_RATE_LIMIT_PER_MIN: '5',
    });

    appServer = createAppServer(cfg);
    await new Promise<void>((resolve) => appServer.listen(0, '127.0.0.1', resolve));
    const appPort = (appServer.address() as AddressInfo).port;
    appUrl = `http://127.0.0.1:${appPort}`;
  });

  afterAll(async () => {
    await Promise.all([
      new Promise<void>((resolve) => mockServer.close(() => resolve())),
      new Promise<void>((resolve) => appServer.close(() => resolve())),
    ]);
  });

  it('serves /healthz, /robots.txt, security headers, and redacted /api/config', async () => {
    const hz = await fetch(`${appUrl}/healthz`);
    expect(hz.status).toBe(200);
    expect(hz.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(hz.headers.get('x-content-type-options')).toBe('nosniff');
    expect(hz.headers.get('x-frame-options')).toBe('DENY');
    expect(hz.headers.get('referrer-policy')).toBe('no-referrer');

    const robots = await fetch(`${appUrl}/robots.txt`);
    expect(robots.status).toBe(200);
    expect(await robots.text()).toContain('Disallow: /');

    const cfgText = await (await fetch(`${appUrl}/api/config`)).text();
    expect(cfgText).not.toContain(SECRET_KEY);
    expect(cfgText).not.toContain(ACCESS_CODE);
  });

  it('enforces access code, validates mock AI output, blocks redirects/BYOK SSRF, redacts secrets, and rate-limits', async () => {
    const reqBody = JSON.stringify({
      task: 'format_convert',
      params: { source: '国际单位制中电阻的单位是？\n答案：欧姆' },
    });

    // 1. 缺口令 -> 401
    const unauth = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: reqBody,
    });
    expect(unauth.status).toBe(401);

    // 2. 正常 mock -> 200 且强制 draft
    mockMode = 'ok';
    const okRes = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: reqBody,
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { candidates: Array<{ answer: string }> };
    expect(okJson.candidates[0].answer).toBe('欧姆');

    // 3. 畸形输出 -> 422
    mockMode = 'malformed';
    const badRes = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: reqBody,
    });
    expect(badRes.status).toBe(422);

    // 4. 上游 302 重定向 -> 502 拦截
    mockMode = 'redirect';
    const redirRes = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: reqBody,
    });
    expect(redirRes.status).toBe(502);

    // 5. 错误信息严格脱敏
    mockMode = 'leak';
    const leakText = await (
      await fetch(`${appUrl}/api/ai/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
        body: reqBody,
      })
    ).text();
    expect(leakText).not.toContain(SECRET_KEY);

    // 6. BYOK 用户自定义回环地址即使在 ALLOW_INSECURE_HTTP=true 时仍被拦截 (400)
    const byokSsrf = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: JSON.stringify({
        task: 'format_convert',
        params: { source: '测试' },
        clientConfig: { endpoint: mockUrl, model: 'test', apiKey: 'sk-user-key-123456' },
      }),
    });
    expect(byokSsrf.status).toBe(400);

    // 7. 超出每分钟 5 次限制 -> 429
    const limited = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: reqBody,
    });
    expect(limited.status).toBe(429);
  });
});
