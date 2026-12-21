// SPDX-License-Identifier: Apache-2.0
// Read the browser or desktop C0 benchmark JSON. Missing phases are never counted as 0 ms.
import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(process.argv[2], 'utf8').trim().split(/\r?\n/).at(-1));
const samples = report.moduleSamples ?? report.samples;
const modules = new Map();
for (const [index, { marks }] of samples.entries()) {
  for (const [name, time] of marks) {
    const [, phase, id] = name.split(':');
    if (!modules.has(id)) modules.set(id, Array.from(samples, () => ({})));
    const row = modules.get(id)[index];
    if (Object.hasOwn(row, phase)) throw new Error(`Multiple ${name} in sample ${index}`);
    row[phase] = time;
  }
}

console.log('| 模块 | 清单 | 平台解析 | 启动目标 | 装载耗时 | 内核登记时刻 | 激活耗时 | active 时刻 | SDK 激活耗时 | 沙箱存活 |');
console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
for (const [id, rows] of modules) {
  const count = key => rows.filter(row => row[key] !== undefined).length;
  function median(end, start) {
    const values = rows.map(row => row[end] - (start ? row[start] : 0)).filter(Number.isFinite).sort((a, b) => a - b);
    const n = values.length;
    if (!n) return '—';
    const ms = (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2;
    return ms.toFixed(1) + (n === rows.length ? '' : ` (${n}/${rows.length})`);
  }
  const cells = [
    '`' + id + '`', count('catalog'), count('eligible'), count('enabled'), median('loaded', 'fetch'),
    median('register'), median('end', 'begin'), median('active'), median('sdkEnd', 'sdkBegin'),
    count('executor') - count('terminate'),
  ];
  console.log('| ' + cells.join(' | ') + ' |');
}
