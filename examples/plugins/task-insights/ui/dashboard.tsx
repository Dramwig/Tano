import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { PluginJson, TanoPluginViewApi } from '@tano.page/workbench/plugin-sdk';
import { emptySummary, statuses, type DashboardState } from '../model';
import notices from '../THIRD_PARTY_NOTICES.txt';
import './style.css';

function Dashboard({ api }: { api: TanoPluginViewApi }) {
  const [state, setState] = useState<DashboardState>({ ...emptySummary(), query: '', includeArchived: false, loading: true, error: '' });
  const [query, setQuery] = useState(''), [archived, setArchived] = useState(false), [selected, setSelected] = useState(-1);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const initialized = useRef(false);
  useEffect(() => api.onState(value => {
    const next = value as DashboardState;
    if (!initialized.current) { setQuery(next.query); setArchived(next.includeArchived); initialized.current = true; }
    setState(next);
  }), [api]);
  useEffect(() => api.onTheme(({ mode }) => { void api.postMessage({ type: 'theme', mode }).catch(() => {}); }), [api]);
  const send = async (message: PluginJson) => {
    setBusy(true); setError('');
    try { await api.postMessage(message); } catch (cause) { setError(cause instanceof Error ? cause.message : '请求未完成，请重试。'); }
    finally { setBusy(false); }
  };
  const rows = state.rows.filter(row => selected < 0 || row.status === selected);
  return <main>
    <header><div><span className="eyebrow">同页 · 工作区任务</span><h1>任务统计</h1><p>看见进度，找到下一步。</p></div>
      <button className="secondary" data-autp-id="refresh" disabled={busy || state.loading} onClick={() => void send({ type: 'refresh' })}>刷新统计</button></header>
    <form onSubmit={event => { event.preventDefault(); void send({ type: 'filter', query, includeArchived: archived }); }}>
      <label className="search">搜索任务<input data-autp-id="query" aria-label="搜索任务" maxLength={200} placeholder="按名称或描述筛选" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label className="checkbox"><input type="checkbox" checked={archived} onChange={event => setArchived(event.target.checked)} />包含归档任务</label>
      <button data-autp-id="apply" disabled={busy || state.loading}>应用筛选</button>
    </form>
    <p role="status">{state.loading ? '正在读取任务…' : state.error ? '统计未完成' : `已统计 ${state.loaded} 项任务${state.total === null ? '' : `，匹配 ${state.total} 项`}`}</p>
    <p className="scope">{state.query ? `当前搜索：${state.query} · ` : ''}{state.includeArchived ? '包含归档' : '排除归档'} · 仅统计可完成的事件</p>
    {(error || state.error) && <p role="alert">{error || state.error}</p>}
    {state.truncated && <p className="notice">当前为部分统计：每次最多读取 1,000 项或 40 页。请缩小搜索范围后重试。</p>}
    {state.skipped > 0 && <p className="notice">有 {state.skipped} 项未能读取，未计入统计。</p>}
    {!state.loading && !state.error && <>
      <div className="metrics" aria-label="按状态筛选">{statuses.map((label, i) => <button key={label} data-autp-id={'status-' + i} className={selected === i ? 'metric selected' : 'metric'}
        aria-pressed={selected === i} onClick={() => setSelected(selected === i ? -1 : i)}><span>{label}</span><strong>{state.counts[i]}</strong></button>)}</div>
      {state.chart && <section className="panel" aria-label="任务分布"><h2>状态分布</h2>
        <img className="chart" src={state.chart} alt={`任务状态分布：${statuses.map((label, i) => label + ' ' + state.counts[i] + ' 项').join('，')}`} /></section>}
      <section className="panel" aria-label="任务预览"><div className="panel-heading"><h2>{selected < 0 ? '任务预览' : statuses[selected]}</h2>
        <button className="text-button" onClick={() => setSelected(-1)} disabled={selected < 0}>显示全部状态</button></div>
        <p>每种状态预览按名称排序的前 20 项；统计包含本次读取的全部任务。</p>
        {rows.length ? <table><thead><tr><th>任务</th><th>状态</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><td>{row.title}</td><td><span className={`badge status-${row.status}`}>{statuses[row.status]}</span></td></tr>)}</tbody></table> : <p className="empty">没有符合条件的任务。</p>}
      </section>
    </>}
    <footer><span>任务数据保留在工作区中，统计只读。</span><details><summary>开源组件许可</summary><pre>{notices}</pre></details></footer>
  </main>;
}

export default function mount(api: TanoPluginViewApi) {
  const root = createRoot(document.querySelector('#app')!);
  root.render(<Dashboard api={api} />);
  addEventListener('pagehide', () => root.unmount(), { once: true });
}
