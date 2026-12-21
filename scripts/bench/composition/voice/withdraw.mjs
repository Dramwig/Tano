// SPDX-License-Identifier: Apache-2.0
// Chromium's synthetic device only. No access to an actual microphone or API.
import assert from 'node:assert/strict';

export const launchOptions = { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] };

export function instrument(code) {
  const api = 'canUseApi: () => assistant.canTranscribeApi,';
  const transcribe = 'transcribe: (request, signal) => assistant.transcribeAudio(request, signal),';
  const active = 'const voiceActive = computed(';
  for (const text of [api, transcribe, active]) assert.equal(code.split(text).length, 2);
  return code.replace(api, 'canUseApi: () => true,')
    .replace(transcribe, `transcribe: (_request,signal) => {
      const probe = window.__voice;
      probe.requests++;
      signal.addEventListener('abort',()=>{ probe.aborts++; },{once:true});
      return new Promise(resolve=>{probe.finish=()=>resolve('过期转录结果');});
    },`)
    .replace(active, `const controller = { voice, startVoiceInput, retired:false };
      window.__voice.controllers.push(controller);
      onBeforeUnmount(()=>{controller.retired=true;});
    ` + active);
}

export async function prepare(page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const probe = window.__voice = { controllers: [], streams: [], requests: 0, aborts:0, delayed: true };
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (constraints.audio !== true || constraints.video) throw Error('unexpected device');
      const stream = await get(constraints);
      probe.streams.push(stream);
      if (probe.delayed) await new Promise(resolve => { probe.release = resolve; });
      return stream;
    };
  });
}

export async function exercise(page, click) {
  const track = () => page.evaluate(() => ({
    tracks: window.__voice.streams.map(s => s.getAudioTracks()[0].readyState),
    requests: window.__voice.requests,
    aborts: window.__voice.aborts,
    states: window.__voice.controllers.map(c => c.voice.state.value),
    timers: window.__activeIntervals().filter(t => t.source.endsWith('voice-input.ts')).map(t => t.delay),
  }));
  async function change(choice) {
    // The floating assistant can cover the launcher at this viewport.
    // Enter confirms recording globally. Space activates just the focused button.
    await page.getByRole('button',{name:'组合',exact:true}).first().press('Space');
    await click('单个模块');
    const select = page.locator('label.module').filter({hasText:'同页助手 ·'}).locator('select');
    await select.selectOption(choice,{timeout:8000});
    await click('预览并应用');
    await click('确认应用');
    await page.locator('.composition-backdrop').waitFor({state:'detached',timeout:12000});
  }
  for (const [index,phase] of ['requesting','recording','transcribing'].entries()) {
    const delayed = phase==='requesting';
    await page.evaluate(delayed => {
      window.__voice.delayed = delayed;
      window.__assistantStore().open();
    },delayed);
    await page.locator('aside.assistant-panel:visible').first().waitFor({timeout:10000});
    const owner=await page.evaluate(() => {
      const panels=window.__voice.controllers;
      const i=panels.findLastIndex(c=>!c.retired);
      panels[i].startVoiceInput();
      return i;
    });
    await page.waitForFunction(([index,owner]) => {
      const probe = window.__voice;
      return probe.streams.length === index+1 &&
        (probe.delayed ? !!probe.release : probe.controllers[owner].voice.state.value === 'recording');
    },[index,owner],{timeout:8000});
    if (phase==='transcribing') {
      // getUserMedia and MediaRecorder use Chromium's synthetic audio. Let
      // it produce chunks, then hold the test transcription until disposal.
      await page.waitForTimeout(450);
      await page.evaluate(i=>window.__voice.controllers[i].voice.confirm(),owner);
      await page.waitForFunction(()=>window.__voice.requests===1,undefined,{timeout:5000});
    }
    const before = await track();
    assert.equal(before.tracks[index],phase==='transcribing'?'ended':'live');
    assert.equal(before.states[owner],phase);
    assert.equal(before.timers.length,phase==='recording'?3:0);
    await change('off');
    await page.waitForFunction(i=>window.__voice.controllers[i].retired,owner,{timeout:5000});
    if (delayed) await page.evaluate(() => window.__voice.release());
    await page.waitForFunction(()=>window.__voice.streams.every(s=>!s.active),undefined,{timeout:5000});
    await change('follow');
    if (phase==='transcribing') {
      await page.evaluate(()=>window.__voice.finish());
      assert.ok(!await page.evaluate(()=>window.__assistantStore().prompt.includes('过期转录结果')));
    }
    await page.evaluate(async i => { await window.__voice.controllers[i].voice.start(); },owner);
    const restored = await track();
    assert.deepEqual(restored.tracks,Array(index+1).fill('ended'));
    assert.ok(restored.states.every(state=>state==='idle'));
    assert.deepEqual(restored.timers,[]);
    assert.equal(restored.requests,Number(phase==='transcribing'));
    assert.equal(restored.aborts,restored.requests);
    console.log(JSON.stringify({phase,owner,before,restored}));
  }
}
