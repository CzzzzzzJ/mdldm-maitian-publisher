import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { validate } from '../lib/bundle.js';
globalThis.chrome = { debugger: { onDetach: { addListener() {} } } };
const { ADAPTERS } = await import('../lib/publish.js');

test('A站定时稿件缺状态文字时，必须核对对应作品公开页', async () => {
  const links = ADAPTERS.acfun.links;
  const p = {title:'测试'};
  const rows = [{title:'测试',status:'',planned:'2026-11-28 13:26',urls:['https://www.acfun.cn/v/ac123']}];
  const cutoff = '2026-11-27T14:00:00+08:00';
  assert.equal((await links.confirm(rows,p,cutoff,async()=>false)).url,'');
  const published = await links.confirm(rows,p,cutoff,async()=>true);
  assert.equal(published.url,rows[0].urls[0]);
  assert.equal(published.time,undefined);
  assert.equal((await links.confirm([{...rows[0],status:'审核中'}],p,cutoff,async()=>true)).status,'审核中');
});

test('A站立即发布用后台相对时间作关联证据，不编造精确发布时间', async () => {
  const {confirm} = ADAPTERS.acfun.links;
  const row = {title:'测试',status:'',earliest:1795856400000,urls:['https://www.acfun.cn/v/ac123']};
  const cutoff = new Date(row.earliest - 60000).toISOString();
  const result = await confirm([row], {title:'测试'}, cutoff, async()=>true);
  assert.equal(result.url,row.urls[0]);
  assert.equal(result.time,undefined);
  assert.equal((await confirm([row], {title:'测试'}, new Date(row.earliest + 1).toISOString(), async()=>true)).url,'');
});

test('缺少可信时间下限时不自动回填旧稿', () => {
  const row = { title:'同名', status:'已发布', time:'2025-01-01T00:00:00Z', urls:['https://www.acfun.cn/v/ac123'] };
  for (const cutoff of [undefined, '无效时间']) assert.equal(ADAPTERS.acfun.links.match([row], {title:'同名'}, cutoff).status, '待核对');
});

test('扩展仅授权 A 站投稿后台与作品公开页的精确域名', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));
  assert.deepEqual(manifest.host_permissions.filter(pattern => pattern.includes('acfun.cn')).sort(),
    ['https://member.acfun.cn/*', 'https://www.acfun.cn/*']);
});

test('审核通过不等于已公开：验证同一作品后才回填', async () => {
  const {confirm} = ADAPTERS.acfun.links;
  const url = 'https://www.acfun.cn/v/ac123';
  const p = {title:'本期作品'};
  const row = {title:p.title,status:'审核通过',time:'2026-11-27 14:01',urls:[url]};
  const cutoff = '2026-11-27T14:00:00+08:00';
  const checked = [];
  const result = await confirm([row],p,cutoff,async (...args) => { checked.push(args); return true; });
  assert.deepEqual(checked, [[url, p.title]]);
  assert.equal(result.status,'已发布');
  assert.equal(result.url,url);
  for (const check of [async()=>false, async()=>{throw new Error('页面打不开')}]) {
    const out = await confirm([row],p,cutoff,check);
    assert.equal(out.status,'待核对');
    assert.equal(out.url,'');
  }
  const old = await confirm([{...row,time:'2026-11-27 13:59'}],p,cutoff,async()=>{
    assert.fail('不应检查同名旧稿');
  });
  assert.equal(old.url,'');
});

test('审核通过但未到计划发布时间的稿件仍为定时发布', async () => {
  const {confirm} = ADAPTERS.acfun.links;
  const p = {title:'本期作品'};
  const row = {title:p.title,status:'审核通过',planned:new Date(Date.now()+864e5).toISOString(),
    urls:['https://www.acfun.cn/v/ac123']};
  let calls = 0;
  const out = await confirm([row],p,'2026-11-27T14:00:00+08:00',async()=>{calls++;return true});
  assert.equal(out.status,'定时发布');
  assert.equal(out.url,'');
  assert.equal(calls,0);
});

test('A 站稿件类型未选时默认原创，已有的转载不覆盖', () => {
  for (const initial of [null, '原创', '转载']) {
    let clicked = 0;
    const controls = ['原创','转载'].map(name => ({
      checked: initial === name, disabled: false, getClientRects: () => [1],
      closest: () => ({innerText:name}),
      click() { clicked++; this.checked = true; },
    }));
    const group = {querySelectorAll:()=>controls};
    const page = vm.createContext({location:new URL(ADAPTERS.acfun.url),document:{querySelectorAll:()=>[group]}});
    assert.equal(vm.runInContext(ADAPTERS.acfun.originalDefault, page), initial || '原创');
    assert.equal(clicked, initial ? 0 : 1);
  }
});

test('A 站标签填完回读：已有的不重复，拒收的单独提醒', async () => {
  const selected = ['已有'], values = [], reviews = [];
  let current = '';
  const io = {
    read: async () => [...selected],
    add: async tag => { current = tag; values.push(tag); if (tag !== '拒收') selected.push(tag); },
  };
  await ADAPTERS.acfun.fillTags({ p:{ tags:['已有','新增','新增','拒收'] }, log:()=>{}, requireReview:m=>reviews.push(m) }, io);
  assert.deepEqual(values,['新增','拒收']);
  assert.equal(current,'拒收');
  assert.deepEqual(selected,['已有','新增']);
  assert.equal(reviews.length,1);
  assert.match(reviews[0],/拒收/);
});

test('A 站超过页面六个标签上限时提前提示', () => {
  const result=validate({version:1,video:'v.mp4',platforms:{acfun:{title:'标题',tags:['1','2','3','4','5','6','7']}}});
  assert.ok(result.errors.some(x=>/最多 6 个/.test(x)));
});

test('A 站复用 B 站分区意图，A 站显式选择优先，未知分区不套默认', () => {
  const select = ADAPTERS.acfun.category;
  assert.deepEqual(select({}), ['科技', '科技制造']);
  assert.deepEqual(select({}, { category: '人工智能' }), ['科技', '科技制造']);
  assert.deepEqual(select({ bilibiliCategory: '游戏 / 单机游戏' }), ['游戏', '主机单机']);
  assert.deepEqual(select({ category: '科技 / 人文科普' }, { category: '人工智能' }), ['科技', '人文科普']);
  assert.equal(select({}, { category: '旅游' }), null);
});

test('按确认的 A 站子分区映射社科和游戏，不猜游戏大类', () => {
  const select = ADAPTERS.acfun.category;
  for (const [from, to] of [
    ['社科·法律·心理', ['科技','人文科普']],
    ['知识 / 人文历史', ['鱼塘','历史']],
    ['游戏 / 单机游戏', ['游戏','主机单机']],
    ['电子竞技', ['游戏','电子竞技']],
    ['手机游戏', ['游戏','手机游戏']],
    ['王者荣耀', ['游戏','王者荣耀']],
    ['网络游戏', ['游戏','网络游戏']],
    ['桌游棋牌', ['游戏','桌游卡牌']],
  ]) assert.deepEqual(select({}, { category: from }), to, from);
  assert.equal(select({}, { category: '游戏' }), null);
  assert.equal(select({}, { category: '生活 / 单机游戏' }), null);
});

test('空白标题不能通过 A 站校验', () => {
  assert.match(validate({version:1,video:'video.mp4',platforms:{acfun:{title:'   '}}}).errors.join(' '),/A站.*title/);
});

test('A 站按投稿页实际字数限制校验标题和简介', () => {
  const result = validate({ version: 1, video: 'video.mp4', platforms: {
    acfun: { title: '字'.repeat(51), desc: '字'.repeat(1001) }
  } });
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /上限 50$/);
  assert.match(result.errors[1], /上限 1000$/);
});

test('只回填唯一公开稿件，不接受后台地址、同名或过期时间', () => {
  const match = ADAPTERS.acfun.links.match, url = 'https://www.acfun.cn/v/ac123';
  const row = {title:'本期作品',status:'已发布',time:'2026-11-27 14:00',urls:[url+'?foo=bar']};
  const p = {title:row.title}, cutoff = '2026-11-27T13:00:00+08:00';
  assert.equal(match([row],p,cutoff).url,url);
  assert.equal(match([row,row],p,cutoff).url,'');
  for(const variant of [{status:'审核中'}, {status:'审核通过'}, {urls:[ADAPTERS.acfun.links.url]}, {time:''},{time:'2026-11-27 12:00'}]) {
    assert.equal(match([{...row,...variant}],p,cutoff).url,'');
  }
  assert.equal(match([{...row,title:'其他作品'}],p,cutoff),null);
});

test('上传页只有本地预览或重新上传提示时，不报完成', () => {
  const id = 'acfun';
  {
    const editable = { name: 'title desc', getAttribute: () => '', getClientRects: () => [1] };
    const page = vm.createContext({
      location: new URL(ADAPTERS[id].url),
      document: {
        body: { innerText: '重新上传' },
        querySelectorAll: () => [editable],
        querySelector: () => ({ readyState: 4, currentSrc: 'blob:preview' })
      }
    });
    assert.equal(vm.runInContext(ADAPTERS[id].uploadDone, page), false);
    page.document.body.innerText = '视频上传失败';
    assert.equal(vm.runInContext(ADAPTERS[id].uploadError, page), true);
    assert.equal(vm.runInContext(ADAPTERS[id].uploadDone, page), false);
  }
});

test('A 站稿件管理直接读当前视频列表，不回到投稿首页', () => {
  const links = ADAPTERS.acfun.links;
  const page = vm.createContext({
    location: new URL(links.url),
    document: { body: { innerText: '视频稿件' }, querySelector: s => s === '.c-content-list' ? {} : null, querySelectorAll: () => [] }
  });
  assert.equal(new URL(links.url).pathname, '/video-history');
  assert.ok(vm.runInContext(links.ready, page));
});
