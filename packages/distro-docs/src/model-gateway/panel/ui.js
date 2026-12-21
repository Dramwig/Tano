// SPDX-License-Identifier: Apache-2.0
const node = id => document.getElementById(id);
const healthLabel = { ready:'可尝试，未验证上游', revoked:'授权已失效', exhausted:'额度已耗尽', paused:'等待恢复' };
const refresh = () => kernelView.postMessage('refresh').catch(() => { node('status').textContent = '暂时无法刷新'; });
function rows(id, values) {
  node(id).replaceChildren(...values.map(([label, detail]) => {
    const row = document.createElement('article');
    const name = document.createElement('strong');
    name.textContent = label;
    row.append(name, document.createTextNode(detail));
    return row;
  }));
}
kernelView.onState(packet => {
  const state = packet?.state;
  node('status').textContent = !state ? '服务未启用或本机授权不可用，请检查组合。'
    : state.running ? '正在监听本机端口' : state.routes.length ? '监听已停止' : '尚未配置连接';
  const strategies = { ordered:'顺序', roundRobin:'轮询', weighted:'加权轮询' };
  const reasons = { ...strategies, affinity:'会话亲和', fallback:'低优先级兜底', crossProvider:'已授权跨服务商兜底' };
  rows('routes', (state?.routes ?? []).map(r => {
    const last = r.lastMatch;
    const match = last ? ' · 最近选择 ' + last.id + '（' + reasons[last.reason] + '）' : '';
    return ['路由 ' + r.alias, strategies[r.strategy] + ' · 可尝试协议 ' + (r.protocols.join(' / ') || '无') + match];
  }));
  rows('connections', (state?.connections ?? []).map(c => ['连接 ' + c.id, healthLabel[c.health] + ' · ' + c.calls + ' 次请求 · 已预留 ' + c.reserved + ' Token · 上报 ' + c.reportedTokens + ' · 未报告 ' + c.unreported + ' 次']));
  node('clients').textContent = state ? String(state.clients) : '—';
});
document.documentElement.style.colorScheme = kernelView.theme().mode;
node('refresh').onclick = refresh;
refresh();
