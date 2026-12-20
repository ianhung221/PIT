import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifySupportUnits } from "./browser-support.mjs";
import { verifyDebrief } from "./browser-debrief.mjs";
import { verifyPitSupport } from "./browser-pit-support.mjs";
import { verifyPitPolicy } from "./browser-pit-policy.mjs";
import { verifyControl } from "./browser-control.mjs";
import { verifyPlayerDriving } from "./browser-player-driving.mjs";
import { verifyPractice } from './browser-practice.mjs';
import { verifyPracticeRepair } from './browser-practice-repair.mjs';
import { verifyVehicleIntegration } from './browser-vehicle-integration.mjs';
import { verifyVehicleRollover } from './browser-vehicle-rollover.mjs';
import { verifyVehiclePit } from './browser-vehicle-pit.mjs';
import { verifyNetworkControls } from './browser-network-controls.mjs';
import { verifyNetworkLifecycle } from './browser-network-lifecycle.mjs';
import { verifyHudLayout } from './browser-hud-layout.mjs';
import { recordAiBaseline } from './browser-ai-baseline.mjs';
import { verifyNetworkSupport } from './browser-network-support.mjs';
import { verifyBrowserTurnaround } from './browser-turnaround.mjs';
import { verifyLongChase } from './browser-long-chase.mjs';
import { CAMERA_SETTINGS } from "../lib/gameConfig.ts";

const url = process.env.PIT_TEST_URL ?? "http://127.0.0.1:4174/PIT/";
const worldCheck = process.env.PIT_TEST_WORLD === "true";
const practiceCheck = process.env.PIT_TEST_PRACTICE === 'true';
const weather = process.env.PIT_TEST_WEATHER ?? "rain";
const scene = process.env.PIT_TEST_SCENE ?? "highway";
const quality = process.env.PIT_TEST_QUALITY ?? "high";
const artifactDirectory=`work/browser-smoke-${Date.now()}`;
let captureIndex=0;
const edge = process.env.EDGE_PATH
  ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const port = 9300 + Math.floor(Math.random() * 500);
const profile = join(tmpdir(), `pit-edge-smoke-${Date.now()}`);
const browser = spawn(edge, [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  url,
], { stdio: "ignore" });

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findPage() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      const page = pages.find((item) => item.type === "page" && item.url.startsWith(url));
      if (page) return page;
    } catch {
      // Edge may need a moment to expose its DevTools endpoint.
    }
    await delay(250);
  }
  throw new Error("Could not connect to the headless Edge page.");
}

const page = await findPage();
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

let nextId = 0;
const pending = new Map();
const runtimeErrors = [];
const failedRequests = [];
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id) {
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
    else request.resolve(message.result);
  } else if (message.method === "Runtime.exceptionThrown") {
    runtimeErrors.push(message.params.exceptionDetails.text);
  } else if (message.method === "Network.loadingFailed" && !message.params.canceled) {
    failedRequests.push(message.params.errorText);
  }
});

function command(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error(`Timeout: ${method}`));},20000);pending.set(id,{resolve,reject,method,timer});socket.send(JSON.stringify({id,method,params}));});
}

async function evaluate(expression) {
  const result = await command("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
}

async function capture(name) {
  const result = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await mkdir(artifactDirectory, { recursive: true });
  const prefix = worldCheck ? `${scene}-${weather}-${quality}-` : "";
  const path=`${artifactDirectory}/${++captureIndex}-${prefix}${name}.png`;
  await writeFile(path, Buffer.from(result.data, "base64"),{flag:'wx'});
  console.log('capture',path);
}

async function waitFor(expression, description) {
  for (let attempt = 0; attempt < 90; attempt++) {
    if (await evaluate(expression)) return;
    await delay(500);
  }
  await capture("failed-" + description);
  const text = await evaluate("document.body.innerText");
  throw new Error(`Timed out waiting for ${description}: ${text.slice(0, 1200)}`);
}

try {
  await Promise.all([command("Runtime.enable"), command("Page.enable"), command("Network.enable")]);
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  if (worldCheck) {
    await command("Page.addScriptToEvaluateOnNewDocument", { source: `window.__pitRoots = new Set(); window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, root) => window.__pitRoots.add(root), onCommitFiberUnmount: () => {} };` });
    await command("Page.reload", { ignoreCache: true });
  }
  console.log("browser: protocols enabled");
  await waitFor('Boolean(document.querySelector(".deploy-button"))', "briefing");
  await delay(1000);
  if(new URL(url).searchParams.get('setup')==='1')await waitFor('document.body.innerText.includes("多城鎮路網")','network-setup');
  const briefing = await evaluate(`({
    title: document.title,
    deploy: Boolean(document.querySelector(".deploy-button")),
    text: document.body.innerText
  })`);
  if (!briefing.deploy || !briefing.text.includes("部署攔截單位")) {
    throw new Error(`Mission briefing did not hydrate: ${JSON.stringify(briefing)}`);
  }

  if (worldCheck) await evaluate(`(() => {
    const sceneLabels = { city: "城市街區", country: "鄉間公路", highway: "州際高速" };
    [...document.querySelectorAll("button")].find(b => b.textContent.includes(sceneLabels[${JSON.stringify(scene)}]))?.click();
    [...document.querySelectorAll("button")].find(b => b.textContent === "白天").click();
    if (${JSON.stringify(process.env.PIT_TEST_VEHICLE ?? "")} === "interceptor") [...document.querySelectorAll("button")].find(b => b.textContent.includes("攔截跑車")).click();
    if (${JSON.stringify(process.env.PIT_TEST_VEHICLE ?? "")} === "suv") [...document.querySelectorAll("button")].find(b => b.textContent.includes("警用 SUV")).click();
    const q = { low: "低", medium: "中", high: "高" };
    [...document.querySelectorAll(".quality-field button")].find(b => b.textContent === q[${JSON.stringify(quality)}]).click();
    const select = document.querySelector('select[aria-label="選擇天候"]');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, ${JSON.stringify(weather)});
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const input = document.querySelector('.seed-field input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(process.env.PIT_TEST_SEED ?? `BATCH3-${scene}`)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await delay(300);
  if (!practiceCheck && process.env.PIT_TEST_DIFFICULTY) {
    await evaluate(`(() => {const label=${JSON.stringify(({basic:'基礎',normal:'一般',advanced:'進階'})[process.env.PIT_TEST_DIFFICULTY])};[...document.querySelectorAll('button')].find(b=>b.textContent===label).click();})()`);
    await delay(200);
  }
  if (practiceCheck) {
    if (!worldCheck) throw new Error('Practice test requires PIT_TEST_WORLD=true');
    await evaluate(`(() => {const buttons=[...document.querySelectorAll('button')];buttons.find(b=>b.textContent==='PIT 練習').click();if(${JSON.stringify(process.env.PIT_TEST_VEHICLE)}==='interceptor')buttons.find(b=>b.textContent.includes('攔截跑車')).click();})()`);
    await delay(200);
    if(process.env.PIT_TEST_DIFFICULTY) {
      await evaluate(`(() => {const label=${JSON.stringify(({basic:'基礎',normal:'一般',advanced:'進階'})[process.env.PIT_TEST_DIFFICULTY])};[...document.querySelectorAll('button')].find(b=>b.textContent===label).click();})()`);
      await delay(200);
    }
    if (process.env.PIT_TEST_PRACTICE_WEATHER || process.env.PIT_TEST_PRACTICE_SPEED) {
      await evaluate(`(() => {
        for (const [label,value] of [['練習天候',${JSON.stringify(process.env.PIT_TEST_PRACTICE_WEATHER ?? 'clear')}],['練習初速',${JSON.stringify(process.env.PIT_TEST_PRACTICE_SPEED ?? '50')}]]) {
          const input=document.querySelector('select[aria-label="'+label+'"]');
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(input,value);
          input.dispatchEvent(new Event('change',{bubbles:true}));
        }
      })()`);
      await delay(200);
    }
  }
  await evaluate(`document.querySelector(".deploy-button").click()`);
  console.log("browser: mission started");
  await waitFor('Boolean(document.querySelector("canvas") && (document.querySelector(".hud-camera strong") || document.querySelector(".practice-start")))', "game");
  await delay(5000);
  const game = await evaluate(`({
    canvas: Boolean(document.querySelector("canvas")),
    camera: document.querySelector(".hud-camera strong")?.textContent ?? (document.querySelector('.practice-shell')?'練習後方追蹤':''),
    logo: document.querySelector(".game-logo")?.textContent ?? ""
  })`);
  if (!game.canvas || !game.logo.includes("PIT") || !game.camera) {
    throw new Error(`Game canvas or HUD did not load: ${JSON.stringify({ game, runtimeErrors, failedRequests })}`);
  }
  console.log("browser: game loaded");
  if (worldCheck) {
    await evaluate(`window.__pitInspect = () => {
      const result = { runtime: null, world: null, particles: null, mirrors: null, bodies: [] };
      const visited = new Set();
      function walk(f) {
        if (!f || visited.has(f)) return;
        visited.add(f);
        if (f.memoizedProps?.runtime?.current?.road || f.memoizedProps?.runtime?.current?.mode==='practice') result.runtime = f.memoizedProps.runtime.current;
        const object = f.stateNode?.object;
        if (object?.name === "procedural-world") result.world = object;
        if (object?.name === "network-world") result.networkWorld = object;
        if (object?.name === "weather-particles") result.particles = object;
        if (object?.name === "vehicle-mirrors") result.mirrors = object;
        if (f.ref?.current?.setTranslation && !result.bodies.includes(f.ref.current)) result.bodies.push(f.ref.current);
        walk(f.child); walk(f.sibling);
      }
      for (const root of window.__pitRoots) walk(root.current);
      return result;
    }`);
    console.log("world: inspection", await evaluate(`(() => { const s = window.__pitInspect(); return { runtime: !!s.runtime, world: !!s.world, particles: !!s.particles, mirrors: !!s.mirrors, bodies: s.bodies.length, roads: s.world?.children.length }; })()`));
  }

  if(process.env.PIT_TEST_NATURAL_Q4 === 'true'){
    await command("Input.dispatchKeyEvent",{type:"keyDown",key:"ArrowUp",code:"ArrowUp"});
    await evaluate('document.querySelector(".radio-trigger").click()');
    await delay(150);
    await evaluate("[...document.querySelectorAll('.radio-wheel>button')].find(b=>b.textContent.includes('協助封鎖嫌犯')).click()");
    const samples=[];
    for(let i=0;i<100;i++){
      await delay(500);
      samples.push(await evaluate(`(()=>{
        const r=window.__pitInspect().runtime;
        return {elapsed:r.elapsed,player:r.player,suspect:r.suspect,supports:r.supports,
          blockade:r.blockade,radio:r.radioFeedback,command:r.tacticalCommand,result:r.result,
          assessment:r.control,heldFor:r.heldFor,disabledFor:r.disabledFor,outcome:r.outcome,
          supportControl:r.supportControl,attempts:r.attempts,pitQualified:r.pitQualified,
          candidate:!!r.pitCandidate,contactFeedback:r.contactFeedback,
          lastPit:r.diagnostics?.lastSuccess,events:r.diagnostics?.events?.slice(-12)};
      })()`));
      if(process.env.PIT_NATURAL_STEER === 'true'){
        const {player,suspect}=samples.at(-1);
        const dx=suspect.x-player.x,dz=suspect.z-player.z;
        const side=dx*Math.cos(player.yaw)-dz*Math.sin(player.yaw);
        for(const [key,pressed] of [['ArrowLeft',side < -2],['ArrowRight',side > 2]]){
          await command("Input.dispatchKeyEvent",{type:pressed?'keyDown':'keyUp',key,code:key});
        }
      }
      if(samples.at(-1).result!=='playing')break;
    }
    await command("Input.dispatchKeyEvent",{type:"keyUp",key:"ArrowUp",code:"ArrowUp"});
    await command("Input.dispatchKeyEvent",{type:"keyUp",key:"ArrowLeft",code:"ArrowLeft"});
    await command("Input.dispatchKeyEvent",{type:"keyUp",key:"ArrowRight",code:"ArrowRight"});
    await mkdir('work/natural-q4',{recursive:true});
    const path=`work/natural-q4/${Date.now()}.json`;
    await writeFile(path,JSON.stringify({fixture:'Normal mission, continuous acceleration and one Q4 via radio; no injected vehicle positions',samples},null,2),{flag:'wx'});
    console.log('natural Q4 evidence',path);
  } else if(process.env.PIT_TEST_REPORT_FIXTURE){
    const report = JSON.parse(await readFile(process.env.PIT_TEST_REPORT_FIXTURE, 'utf8'));
    await command("Input.dispatchKeyEvent", {type:"keyDown",key:"p"});
    await command("Input.dispatchKeyEvent", {type:"keyUp",key:"p"});
    await delay(300);
    await evaluate(`(() => {
      const report=${JSON.stringify(report)};
      const {runtime:r,bodies}=window.__pitInspect();
      const saved=[report.vehicles.player,report.vehicles.suspect,...report.vehicles.supports];
      saved.forEach((item,i)=>{
        const s=item.state, body=bodies[i];
        body.setTranslation({x:s.x,y:s.pose.y,z:s.z},true);
        body.setRotation(s.pose.quaternion,true);
        body.setLinvel({x:0,y:0,z:0},true);
        body.setAngvel({x:0,y:0,z:0},true);
        Object.assign(i===0?r.player:i===1?r.suspect:r.supports[i-2],s,{speed:0,lateralSpeed:0});
      });
      Object.assign(r.blockade,report.blockade);
      r.tacticalCommand=${process.env.PIT_REPORT_Q4_UI === 'true' ? 'null' : "'block-front'"};
      r.elapsed=report.elapsed;
    })()`);
    await command("Input.dispatchKeyEvent", {type:"keyDown",key:"p"});
    await command("Input.dispatchKeyEvent", {type:"keyUp",key:"p"});
    if(process.env.PIT_REPORT_Q4_UI === 'true'){
      await evaluate(`document.querySelector(".radio-trigger").click()`);
      await delay(150);
      await evaluate(`[...document.querySelectorAll('.radio-wheel>button')].find(b=>b.textContent.includes('協助封鎖嫌犯')).click()`);
    }
    const samples=[];
    const sampleCount=Number(process.env.PIT_REPORT_SAMPLES??40);
    for(let i=0;i<sampleCount;i++){
      await delay(500);
      samples.push(await evaluate(`(() => {
        const r=window.__pitInspect().runtime;
        return {elapsed:r.elapsed,suspect:r.suspect,supports:r.supports,blockade:r.blockade,radio:r.radioFeedback,
          supportControl:r.supportControl,drivers:r.networkDrivers?.slice(1).map(d=>({turnaroundStopping:d.turnaroundStopping,local:d.local}))};
      })()`));
    }
    await mkdir('work/report-fixture',{recursive:true});
    const path=`work/report-fixture/${Date.now()}.json`;
    await writeFile(path,JSON.stringify({fixture:'reported snapshot; positions and partial blockade restored; cars then simulate normally',map:report.map,samples},null,2),{flag:'wx'});
    console.log('report fixture evidence',path);
  } else if(process.env.PIT_TEST_LONG_CHASE==='true'){
    await verifyLongChase({evaluate,command,delay,capture,waitFor});
    if(runtimeErrors.length||failedRequests.length)throw Error(JSON.stringify({runtimeErrors,failedRequests}));
  } else if(process.env.PIT_TEST_TURNAROUND==='true'){
    await verifyBrowserTurnaround({evaluate,command,delay,capture,waitFor});
    if(runtimeErrors.length||failedRequests.length)throw Error(JSON.stringify({runtimeErrors,failedRequests}));
  } else if(process.env.PIT_TEST_NETWORK_SUPPORT==='true'){
    await verifyNetworkSupport({evaluate,command,delay,capture,waitFor});
  } else if(process.env.PIT_TEST_AI_BASELINE==='true'){
    await recordAiBaseline({evaluate,command,delay,capture,waitFor});
  } else if(process.env.PIT_TEST_HUD_LAYOUT==='true'){
    await verifyHudLayout({evaluate,command,delay,capture});
  } else if(process.env.PIT_TEST_NETWORK_LIFECYCLE==='true'){
    await verifyNetworkLifecycle({evaluate,delay,capture,waitFor});
    if(runtimeErrors.length||failedRequests.length)throw Error(JSON.stringify({runtimeErrors,failedRequests}));
  } else if(process.env.PIT_TEST_NETWORK_CONTROLS==='true'){
    await verifyNetworkControls({evaluate,command,delay,capture});
    if(runtimeErrors.length||failedRequests.length)throw Error(JSON.stringify({runtimeErrors,failedRequests}));
  } else if (process.env.PIT_TEST_MISSION_SETTINGS === 'true') {
    await waitFor('window.__pitInspect().runtime.elapsed>5','mission-driving');
    const state=await evaluate(`(() => {const r=window.__pitInspect().runtime;return {config:r.diagnostics.config,elapsed:r.elapsed,decision:r.decision,roadIndex:r.suspectRoadIndex,result:r.result};})()`);
    const settings=JSON.parse(state.config);
    if(settings.difficulty!==(process.env.PIT_TEST_DIFFICULTY ?? 'normal') || state.result!=='playing')throw Error('Mission difficulty failed: '+JSON.stringify(state));
    console.log('mission settings and driving:',state);
  } else if (process.env.PIT_TEST_VEHICLE_PIT === 'true') {
    if(!worldCheck)throw Error('Vehicle PIT test requires PIT_TEST_WORLD=true');
    await verifyVehiclePit({evaluate,command,delay,capture,waitFor});
    if(runtimeErrors.length||failedRequests.length)throw Error(`Browser errors: ${[...runtimeErrors,...failedRequests].join('; ')}`);
  } else if (process.env.PIT_TEST_ROLLOVER === 'true') {
    if(!worldCheck)throw Error('Rollover test requires PIT_TEST_WORLD=true');
    await verifyVehicleRollover({evaluate,command,delay,capture,waitFor,practice:practiceCheck});
    if(runtimeErrors.length||failedRequests.length)throw Error(`Browser errors: ${[...runtimeErrors,...failedRequests].join('; ')}`);
  } else if (process.env.PIT_TEST_VEHICLE_PHYSICS === 'true') {
    if (!worldCheck) throw new Error('Vehicle physics test requires PIT_TEST_WORLD=true');
    await verifyVehicleIntegration({evaluate,command,delay,capture,waitFor,practice:practiceCheck});
    if(runtimeErrors.length || failedRequests.length) throw new Error(`Browser errors: ${[...runtimeErrors,...failedRequests].join('; ')}`);
    console.log('vehicle integration: all browser fixtures passed', url);
  } else if (practiceCheck) {
    if(process.env.PIT_TEST_PRACTICE_SPEED || process.env.PIT_TEST_PRACTICE_WEATHER) {
      const setting=await evaluate(`(() => {const s=window.__pitInspect();return {speed:s.runtime.player.speed,config:s.runtime.diagnostics.config,particles:!!s.particles};})()`);
      const expected=Number(process.env.PIT_TEST_PRACTICE_SPEED ?? 50)/3.6;
      if(Math.abs(setting.speed-expected)>.001 || setting.particles !== ((process.env.PIT_TEST_PRACTICE_WEATHER ?? 'clear')!=='clear')) throw Error('Practice configuration failed: '+JSON.stringify(setting));
      console.log('practice settings:',setting);
    }
    if(process.env.PIT_TEST_SETTINGS_ONLY==='true') {
      const selected=await evaluate(`window.__pitInspect().runtime.diagnostics.config`);
      if(!selected.includes(process.env.PIT_TEST_DIFFICULTY ?? 'normal'))throw Error('Difficulty missing from config: '+selected);
      await evaluate(`document.querySelector('.practice-start').click()`);
      await waitFor(`window.__pitInspect().runtime.elapsed>2`, 'practice-moving');
      await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='重設練習').click()`);
      await waitFor(`window.__pitInspect().runtime.phase==='ready' && window.__pitInspect().runtime.elapsed===0`, 'practice-reset-settings');
      console.log('practice settings and reset passed',selected);
    } else {
      if(process.env.PIT_TEST_REPAIR==='true')await verifyPracticeRepair({evaluate,command,delay,capture});
      await verifyPractice({evaluate,command,delay,capture,waitFor});
    }
    if(runtimeErrors.length || failedRequests.length) throw new Error(`Browser errors: ${[...runtimeErrors,...failedRequests].join('; ')}`);
    console.log('practice: all browser fixtures passed', url);
  } else if (process.env.PIT_TEST_DRIVING === "true") {
    if (!worldCheck) throw new Error("Driving test requires PIT_TEST_WORLD=true");
    await verifyPlayerDriving({evaluate,command,delay,capture});
    if (runtimeErrors.length || failedRequests.length) throw new Error(`Browser errors: ${[...runtimeErrors,...failedRequests].join('; ')}`);
  } else if (process.env.PIT_TEST_CONTROL === "true") {
    if (!worldCheck) throw new Error("PIT_TEST_CONTROL requires PIT_TEST_WORLD=true");
    await verifyControl({ evaluate, delay, capture });
    if (runtimeErrors.length || failedRequests.length) throw new Error(`Browser errors: ${[...runtimeErrors, ...failedRequests].join("; ")}`);
    console.log("control: browser fixtures passed", url);
  } else if (process.env.PIT_TEST_POLICY === "true") {
    if (!worldCheck) throw new Error("PIT_TEST_POLICY requires PIT_TEST_WORLD=true");
    await verifyPitPolicy({ evaluate, delay });
    if (runtimeErrors.length || failedRequests.length) throw new Error(`Browser errors: ${[...runtimeErrors, ...failedRequests].join("; ")}`);
  } else if (process.env.PIT_TEST_PIT_SUPPORT === "true") {
    if (!worldCheck) throw new Error("PIT_TEST_PIT_SUPPORT requires PIT_TEST_WORLD=true");
    await verifyPitSupport({ evaluate, command, delay, capture });
    if (runtimeErrors.length || failedRequests.length) throw new Error(`Browser errors: ${[...runtimeErrors, ...failedRequests].join("; ")}`);
    console.log("pit-support: browser fixture passed", url);
  } else if (process.env.PIT_TEST_DEBRIEF === "true") {
    if (!worldCheck) throw new Error("PIT_TEST_DEBRIEF requires PIT_TEST_WORLD=true");
    await verifyDebrief({ evaluate, command, delay, capture });
    if (runtimeErrors.length || failedRequests.length) throw new Error(`Browser errors: ${[...runtimeErrors, ...failedRequests].join("; ")}`);
    console.log("debrief: all browser fixtures passed", url);
  } else if (process.env.PIT_TEST_SUPPORT === "true") {
    await verifySupportUnits({ evaluate, command, delay, capture, waitFor });
    if (runtimeErrors.length || failedRequests.length) throw new Error(`Browser errors: ${[...runtimeErrors, ...failedRequests].join("; ")}`);
    console.log("support: all browser fixtures passed", url);
  } else {
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "c", code: "KeyC" });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "c", code: "KeyC" });
  await delay(500);
  const nextCamera = await evaluate(`document.querySelector(".hud-camera strong")?.textContent ?? ""`);
  if (!nextCamera || nextCamera === game.camera) throw new Error("C camera control did not change mode.");
  if (!nextCamera.includes("駕駛")) throw new Error("The first camera switch did not enter driver view.");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowUp", code: "ArrowUp" });
  await delay(1400);
  console.log("browser: driver acceleration sampled");
  await capture("driver-accelerating");
  console.log("browser: driver screenshot captured");
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowUp", code: "ArrowUp" });
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "r", code: "KeyR" });
  await delay(500);
  await capture("driver-rear-view");
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "r", code: "KeyR" });
  await delay(350);

  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "c", code: "KeyC" });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "c", code: "KeyC" });
  await delay(4500);
  console.log("browser: helicopter sampled");
  const helicopter = await evaluate(`({
    camera: document.querySelector(".hud-camera strong")?.textContent ?? "",
    distance: document.querySelector(".hud-target strong")?.textContent ?? "",
    targetDirection: Boolean(document.querySelector(".target-direction"))
  })`);
  if (!helicopter.camera.includes("直升機")) throw new Error("The second camera switch did not enter helicopter view.");
  const range = Number.parseFloat(helicopter.distance);
  if (range > CAMERA_SETTINGS.helicopterFocusDistance + 2 && !helicopter.targetDirection) throw new Error("The off-screen suspect direction indicator did not appear at long range.");
  if (range < CAMERA_SETTINGS.helicopterFocusDistance - 2 && helicopter.targetDirection) throw new Error("The long-range indicator appeared while both cars were in focus range.");
  await capture("helicopter-long-range");
  console.log("browser: helicopter screenshot captured");
  if (worldCheck) {
    for (let i = 0; i < (process.env.PIT_TEST_LONG === "false" ? 0 : 5); i++) {
      await delay(8000);
      console.log("world: long run", await evaluate(`(() => { const s = window.__pitInspect(); const r = s.runtime; const heights = s.particles ? Array.from(s.particles.geometry.attributes.position.array).filter((_, i) => i % 3 === 1) : []; return { elapsed: r?.elapsed, cars: r ? [r.playerRoadIndex, r.suspectRoadIndex, ...r.supportRoadIndices] : [], loaded: s.world?.children.map(o => Number(o.name.replace("road-segment-", ""))), heightBands: new Set(heights.map(Math.floor)).size }; })()`));
    }
    const check = await evaluate(`(() => { const s = window.__pitInspect(); const r = s.runtime; if(r?.road.network){
      // NET1 uses a single merged road mesh, not streamed road-segment groups.
      const world=s.networkWorld, cars=[r.player,r.suspect,...r.supports];
      const heights=s.particles?Array.from(s.particles.geometry.attributes.position.array).filter((_,i)=>i%3===1):[];
      const road=world?.children[1]?.geometry;
      if(road&&!road.boundingBox)road.computeBoundingBox();
      const bounds=road?.boundingBox;
      const covered=cars.map(car=>!!bounds && car.x>=bounds.min.x && car.x<=bounds.max.x && car.z>=bounds.min.z && car.z<=bounds.max.z);
      const ok=world?.visible===true && world.children[1]?.visible && road?.attributes.position.count>0 &&
        covered.every(Boolean) && s.bodies.length===cars.length && r.unitTrace?.length===cars.length &&
        r.unitTrace.every(u=>u.surfaces?.length===4&&u.surfaces.every(m=>m==='road'||m==='grass'||m==='air'));
      return {ok,covered,heightBands:new Set(heights.map(Math.floor)).size,elapsed:r.elapsed};
    }
    if (!r || !s.world) return { ok: false }; const loaded = new Set(s.world.children.map(o => Number(o.name.replace("road-segment-", "")))); const cars = [r.playerRoadIndex, r.suspectRoadIndex, ...r.supportRoadIndices]; const heights = s.particles ? Array.from(s.particles.geometry.attributes.position.array).filter((_, i) => i % 3 === 1) : []; return { ok: cars.every(i => loaded.has(i)) && loaded.size <= 60, heightBands: new Set(heights.map(Math.floor)).size, elapsed: r.elapsed }; })()`);
    if (!check.ok || (weather !== "clear" && check.heightBands < 16)) throw new Error("World/weather long-run failed: " + JSON.stringify(check));
    await capture("world-" + scene + "-" + weather + "-" + quality);
    console.log("world: verified", JSON.stringify({ scene, weather, quality, ...check }));
    if (weather !== "clear" && process.env.PIT_TEST_WEATHER_END === "true") {
      while (await evaluate(`window.__pitInspect().runtime.elapsed < 80`)) {
        await delay(5000);
        const elapsed = await evaluate(`window.__pitInspect().runtime.elapsed`);
        if (elapsed >= 89) throw new Error("Mission ended before final-ten weather capture.");
      }
      // Helicopter -> chase -> driver, then allow all mirror targets to refresh.
      await command("Input.dispatchKeyEvent", { type: "keyDown", key: "c", code: "KeyC" });
      await command("Input.dispatchKeyEvent", { type: "keyUp", key: "c", code: "KeyC" });
      await command("Input.dispatchKeyEvent", { type: "keyDown", key: "c", code: "KeyC" });
      await command("Input.dispatchKeyEvent", { type: "keyUp", key: "c", code: "KeyC" });
      await delay(1200);
      const weatherEnd = await evaluate(`(() => {
        const s = window.__pitInspect(), material = s.particles?.material;
        const positions = s.particles?.geometry.attributes.position.array ?? [];
        const cells = new Set();
        for (let i=0;i<positions.length;i+=3) cells.add(Math.floor((positions[i]+30)/5)+","+Math.floor(positions[i+1]/2));
        return { elapsed:s.runtime.elapsed, camera:document.querySelector(".hud-camera strong")?.textContent, cells:cells.size, soft:Boolean(material?.alphaMap), mainSize:material?.size, mirrorSize:s.mirrors?.userData.lastWeatherSize, mainOpacity:material?.opacity, mirrorOpacity:s.mirrors?.userData.lastWeatherOpacity };
      })()`);
      if (!weatherEnd.camera.includes("駕駛") || !weatherEnd.soft || weatherEnd.cells < 90 || !(weatherEnd.mirrorSize < weatherEnd.mainSize * .3) || !(weatherEnd.mirrorOpacity < weatherEnd.mainOpacity)) throw new Error("Final-ten weather or mirror material failed: " + JSON.stringify(weatherEnd));
      await capture("weather-final-ten-driver");
      console.log("weather: final ten verified", JSON.stringify(weatherEnd));
    }
    if (process.env.PIT_TEST_WEATHER_ONLY === "true") {
      console.log("weather: weather-only fixture complete");
    } else {
    // Controlled in-browser fixtures exercise both ends of both transitions without
    // changing the shipped game, AI, or 90-second mission duration.
    const transitions = await evaluate(`window.__pitInspect().runtime.road.segments.filter(s => s.kind === "transition").flatMap(s => [s.index, s.index + 1])`);
    const key = async (value, type) => command("Input.dispatchKeyEvent", { type, key: value, code: value === "p" ? "KeyP" : value });
    for (const index of transitions) {
      await key("p", "keyDown"); await key("p", "keyUp");
      await delay(150);
      await evaluate(`(() => {
        const s = window.__pitInspect(), r = s.runtime, seg = r.road.segments[${index}];
        const cars = [r.player, r.suspect, ...r.supports];
        const remaining = [...s.bodies];
        const bodies = cars.map(car => { remaining.sort((a,b) => Math.hypot(a.translation().x-car.x,a.translation().z-car.z)-Math.hypot(b.translation().x-car.x,b.translation().z-car.z)); return remaining.shift(); });
        const fx = -Math.sin(seg.yaw), fz = -Math.cos(seg.yaw);
        for (let i=0;i<4;i++) {
          const offset = [-12, 18, -26, -40][i];
          const x = seg.x + fx * (-36 + offset), z = seg.z + fz * (-36 + offset);
          bodies[i].setTranslation({x,y:-.325,z},true);
          bodies[i].setRotation({x:0,y:Math.sin(seg.yaw/2),z:0,w:Math.cos(seg.yaw/2)},true);
          bodies[i].setLinvel({x:fx*30,y:0,z:fz*30},true);
          bodies[i].setAngvel({x:0,y:0,z:0},true);
          Object.assign(cars[i], {x,z,yaw:seg.yaw,speed:30,lateralSpeed:0});
        }
        r.playerRoadIndex = ${index}-1; r.suspectRoadIndex = ${index}; r.supportRoadIndices = [${index}-1,${index}-1]; r.elapsed=0;
      })()`);
      await delay(400);
      await key("p", "keyDown"); await key("p", "keyUp");
      await key("ArrowUp", "keyDown"); await delay(1600); await key("ArrowUp", "keyUp");
      const crossing = await evaluate(`(() => { const s=window.__pitInspect(),r=s.runtime; return { index:r.playerRoadIndex,speed:r.player.speed,loaded:s.world.children.map(o=>o.name),elapsed:r.elapsed }; })()`);
      if (crossing.index < index || crossing.speed < 10) throw new Error("Transition crossing failed: " + JSON.stringify({ index, crossing }));
      await capture("transition-" + index);
      console.log("world: transition crossed", JSON.stringify({ expected: index, actual: crossing.index, speed: crossing.speed }));
    }
    await key("c", "keyDown"); await key("c", "keyUp");
    await key("c", "keyDown"); await key("c", "keyUp");
    await key("p", "keyDown"); await key("p", "keyUp");
    await delay(150);
    await evaluate(`(() => {
      const s=window.__pitInspect(),r=s.runtime,cars=[r.player,r.suspect,...r.supports],remaining=[...s.bodies];
      const bodies=cars.map(car=>{ remaining.sort((a,b)=>Math.hypot(a.translation().x-car.x,a.translation().z-car.z)-Math.hypot(b.translation().x-car.x,b.translation().z-car.z)); return remaining.shift(); });
      const indices=[2,20,10,11];
      for(let i=0;i<4;i++) {
        const seg=r.road.segments[indices[i]];
        bodies[i].setTranslation({x:seg.x,y:-.325,z:seg.z},true);
        bodies[i].setRotation({x:0,y:Math.sin(seg.yaw/2),z:0,w:Math.cos(seg.yaw/2)},true);
        bodies[i].setLinvel({x:0,y:0,z:0},true); bodies[i].setAngvel({x:0,y:0,z:0},true);
        Object.assign(cars[i],{x:seg.x,z:seg.z,yaw:seg.yaw,speed:0,lateralSpeed:0});
      }
      r.playerRoadIndex=2;r.suspectRoadIndex=20;r.supportRoadIndices=[10,11];r.elapsed=0;
    })()`);
    await delay(400);
    await key("p", "keyDown"); await key("p", "keyUp");
    await key("ArrowDown", "keyDown"); await delay(3500); await key("ArrowDown", "keyUp");
    const reverse = await evaluate(`window.__pitInspect().runtime.player.speed`);
    if (reverse >= -1) throw new Error("Reverse did not engage: " + reverse);
    await capture("driver-reversing");
    console.log("world: reverse sampled", reverse);
    }
  }

  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "q", code: "KeyQ" });
  await delay(300);
  const radioOpen = await evaluate(`Boolean(document.querySelector(".radio-wheel"))`);
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "q", code: "KeyQ" });
  if (!radioOpen) throw new Error("Q radio control did not open the command wheel.");

  if (runtimeErrors.length || failedRequests.length) {
    throw new Error(`Browser errors: ${[...runtimeErrors, ...failedRequests].join("; ")}`);
  }
  console.log(JSON.stringify({ url, title: briefing.title, gameLoaded: true, cameraBefore: game.camera, cameraAfter: nextCamera, helicopter, radioOpen }));
  }
} finally {
  socket.close();
  browser.kill();
}
