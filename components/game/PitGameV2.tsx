"use client";
/* eslint-disable react/no-unknown-property -- React Three Fiber uses Three.js JSX properties. */

import { Canvas } from "@react-three/fiber";
import { Physics } from "@react-three/rapier";
import { useCallback, useEffect, useRef, useState } from "react";
import { CameraRig } from "@/components/game/CameraRig";
import { CockpitView } from "@/components/game/CockpitView";
import { ProceduralWorld } from "@/components/game/ProceduralWorld";
import {NetworkWorld} from './NetworkWorld';
import {Minimap} from './Minimap';
import { RadioCommandWheel } from "@/components/game/RadioCommandWheel";
import { V2VehicleSimulation, type V2HudData } from "@/components/game/V2VehicleSimulation";
import { V2Weather } from "@/components/game/V2Weather";
import { VehicleMirrors } from "@/components/game/VehicleMirrors";
import { logRuntimeEvent, makeV2Runtime, updateRadioFeedback, refreshPitAuthorization, type V2Result, type V2Runtime } from "@/components/game/v2Runtime";
import { CAMERA_LABELS, CAMERA_SETTINGS, QUALITY_SETTINGS, SCENES, VEHICLES, WEATHER, type CameraMode, type MissionConfig } from "@/lib/gameConfig";
import { coordinatePursuit, nextTacticalCommand, ROLE_LABELS, COMMAND_LABELS } from "@/lib/pursuitCoordinator";
import {cancelPursuitAttempt} from '@/lib/pursuitEvents';
import { vehicleDriveability } from "@/lib/vehicleDamage";
import { makeBlockade, missBlockade } from "@/lib/supportContainment";
import { initialControl, CONTROL, PRACTICAL_HOLD } from "@/lib/vehicleControlAssessment";
import { makePlayerDriving, resetPlayerDriving, noteDrivingKey } from "@/lib/playerDriving";
import { PlayerStatus } from './PlayerStatus';
import { FixedPhysicsStepper } from './FixedPhysicsStepper';
import { PitDiagnosticPanel } from './PitDiagnosticPanel';
import { createProblemReport } from './problemReport';
import { makeDiagnostics } from '@/lib/pitDiagnostics';
import type { MissionOutcome, RadioCommand, RadioFeedback } from "@/types/game";

const CAMERA_ORDER: CameraMode[] = ["chase", "driver", "auto"];
const OUTCOME_COPY: Record<MissionOutcome, { eyebrow: string; title: string; detail: string }> = {
  playing: { eyebrow: "PURSUIT ACTIVE", title: "追捕進行中", detail: "維持主追位置並等待安全 PIT 條件。" },
  practical: { eyebrow: "VEHICLE CONTROLLED", title: "攔停成功", detail: "警方持續限制嫌犯車輛前後機動，已確認實質控制。" },
  contained: { eyebrow: "VEHICLE CONTAINED", title: "攔停成功", detail: "車輛與實體護欄已形成穩定封鎖。攔停結果與 PIT 操作品質分開評估。" },
  disabled: { eyebrow: "VEHICLE DISABLED", title: "失能停下", detail: "嫌犯車已失能，警方到場並完成控制確認。" },
  "stopped-mobile": { eyebrow: "TEMPORARY STOP", title: "暫時停車", detail: "嫌犯車仍可駕駛，後援必須完成包圍。" },
  recovered: { eyebrow: "RECOVERED", title: "恢復追捕", detail: "嫌犯已從碰撞中恢復並繼續逃逸。" },
  "escaped-containment": { eyebrow: "CONTAINMENT FAILED", title: "包圍失敗", detail: "嫌犯車仍可行駛並突破封鎖。" },
  "unsafe-pit": { eyebrow: "POLICY VIOLATION", title: "未授權接觸", detail: "本次接觸不符合授權或安全條件，不列入有效 PIT。" },
  failed: { eyebrow: "PURSUIT ENDED", title: "追逐結束", detail: "本局未完成攔停，請檢視決策紀錄後再試一次。" },
  paused: { eyebrow: "OPERATION PAUSED", title: "任務暫停", detail: "準備好後繼續追逐。" },
};

function useControls(onCamera: () => void, onPause: () => void, runtime: React.MutableRefObject<V2Runtime>) {
  const keys = useRef(new Set<string>());
  useEffect(() => {
    const clear = () => { keys.current.clear(); resetPlayerDriving(runtime.current.driving,"視窗失去焦點"); };
    const down = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(event.key)) event.preventDefault();
      const key = event.key.toLowerCase();
      if (!event.repeat && key === "c") onCamera();
      if (!event.repeat && (key === "escape" || key === "p")) { keys.current.clear(); onPause(); return; }
      if (runtime.current.result !== "playing") return;
      if (["f","[","]"].includes(key)) {
        event.preventDefault();
        if (!event.repeat) runtime.current.driving.commands.push(key==="f"?"toggle":key==="["?"down":"up");
        return;
      }
      if (event.repeat && !keys.current.has(key)) { noteDrivingKey(runtime.current.driving,key,true,false); return; }
      noteDrivingKey(runtime.current.driving,key,true);
      keys.current.add(key);
    };
    const up = (event: KeyboardEvent) => { const key=event.key.toLowerCase(); keys.current.delete(key); noteDrivingKey(runtime.current.driving,key,false); };
    const visibility = () => { if (document.hidden) clear(); };
    window.addEventListener("keydown", down, { passive: false });
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [onCamera, onPause, runtime]);
  return keys;
}

function ChaseScene({ config, runtime, keys, cameraMode, paused, onUpdate, onFinish }: {
  config: MissionConfig;
  runtime: React.MutableRefObject<V2Runtime>;
  keys: React.MutableRefObject<Set<string>>;
  cameraMode: CameraMode;
  paused: boolean;
  onUpdate: (data: V2HudData) => void;
  onFinish: (data: { result: "success" | "failed"; outcome: MissionOutcome }) => void;
}) {
  const fogColor = config.time === "night" ? SCENES[config.scene].fogNight : SCENES[config.scene].fogDay;
  // The airborne camera looks through a longer path to the roadway. Preserve
  // weather fog while keeping the same roadway readable from above.
  const aerialWeather = cameraMode === 'auto' && config.weather !== 'clear';
  const visibility = WEATHER[config.weather].visibility;
  return <>
    <color attach="background" args={[fogColor]} />
    <fog attach="fog" args={[fogColor, (aerialWeather ? 55 : 35) * visibility, (aerialWeather ? 310 : 230) * visibility]} />
    <ambientLight intensity={config.time === "night" ? .3 : 1.2} />
    <directionalLight castShadow position={[15, 28, 10]} intensity={config.time === "night" ? .42 : 2.1} color={config.time === "night" ? "#85a7d9" : "#fff1cc"} />
    <Physics gravity={[0, -9.81, 0]} timeStep={1 / 60} maxCcdSubsteps={4} numSolverIterations={8} interpolate={false} paused>
      <FixedPhysicsStepper runtime={runtime} running={()=>!paused && runtime.current.result==='playing'}/>
      {runtime.current.road.network?<NetworkWorld network={runtime.current.road.network} cars={runtime} weather={config.weather}/>:<ProceduralWorld runtime={runtime} config={config} />}
      <V2VehicleSimulation config={config} cameraMode={cameraMode} runtime={runtime} keys={keys} onUpdate={onUpdate} onFinish={onFinish} />
    </Physics>
    <V2Weather config={config} runtime={runtime} />
    <CameraRig runtime={runtime} mode={cameraMode} keys={keys} vehicle={config.vehicle} />
    <CockpitView mode={cameraMode} steering={keys} runtime={runtime} />
    <VehicleMirrors runtime={runtime} mode={cameraMode} quality={config.quality} vehicle={config.vehicle} />
  </>;
}

export function PitGameV2({ config, onExit }: { config: MissionConfig; onExit: () => void }) {
  const [initialRuntime]=useState(()=>makeV2Runtime(config));
  const runtime = useRef<V2Runtime>(initialRuntime);
  useEffect(()=>{
    if(!['localhost','127.0.0.1'].includes(location.hostname))return;
    const w=window as unknown as Record<string,unknown>;w.__pitNetworkMission=()=>runtime.current;
    return()=>{delete w.__pitNetworkMission;};
  },[]);
  const [runId, setRunId] = useState(0);
  const [diagnosticDetails,setDiagnosticDetails]=useState(false);
  const [diagnostics,setDiagnostics]=useState(()=>makeDiagnostics('mission',JSON.stringify(config)));
  const [summaryReason,setSummaryReason]=useState('');
  const [showEvents,setShowEvents]=useState(false);
  const [problemReport,setProblemReport]=useState('');
  const [copyStatus,setCopyStatus]=useState('');
  const [cameraMode, setCameraMode] = useState<CameraMode>("chase");
  const [result, setResult] = useState<V2Result>("playing");
  const [outcome, setOutcome] = useState<MissionOutcome>("playing");
  const [hud, setHud] = useState<V2HudData>(() => ({
    driving: makePlayerDriving(),
    radioFeedback: null,
    tacticalCommand: null,
    contactFeedback: null,
    authorizationExpires: 0,
    missionStage: "playing",
    control: initialControl(),
    heldFor: 0, practicalFor: 0,
    speed: 0,
    distance: 32,
    targetBearing: 0,
    pit: 0,
    suspectDriveability: 1,
    suspectStatus:'動力及轉向可用',supportStatus:['動力及轉向可用','動力及轉向可用'],disabledFor:0,
    playerDriveability: 1,
    biome: config.scene,
    roadIndex: 0,
    authorization: "unknown",
    authorizationReason: "按住 Q，選擇「請求 PIT 授權」",
    assignments: coordinatePursuit({ pitQualified: false, suspectStopped: false, suspectDriveable: true, playerDriveability: 1 }),
  }));
  const [time, setTime] = useState(config.mapMode==='network'?0:90);
  const [radio, setRadio] = useState<RadioFeedback | null>(null);
  const [policy, setPolicy] = useState<{ authorization: V2Runtime["authorization"]; reason: string }>({ authorization: "unknown", reason: "按住 Q，選擇「請求 PIT 授權」" });
  const [debrief, setDebrief] = useState({ attempts: 0, successfulContacts: 0, unsafeContacts: 0, suspectDriveability: 1, events: [] as string[] });
  const cycleCamera = useCallback(() => setCameraMode((current) => CAMERA_ORDER[(CAMERA_ORDER.indexOf(current) + 1) % CAMERA_ORDER.length]), []);
  const togglePause = useCallback(() => setResult((current) => {
    if (current === "success" || current === "failed") return current;
    const next = current === "paused" ? "playing" : "paused";
    if(next === "paused"){
      setProblemReport(createProblemReport(runtime.current,config,process.env.NEXT_PUBLIC_BUILD_VERSION ?? "版本未知／本機開發"));
      setCopyStatus('');
    } else {
      setProblemReport('');
      setCopyStatus('');
    }
    runtime.current.result = next;
    resetPlayerDriving(runtime.current.driving,"暫停／繼續任務");
    runtime.current.outcome = next === "paused" ? "paused" : "playing";
    return next;
  }), [config]);
  const keys = useControls(cycleCamera, togglePause, runtime);
  useEffect(() => {
    if (result !== "playing") { keys.current.clear(); resetPlayerDriving(runtime.current.driving,"任務暫停或結束"); }
  }, [result, keys]);

  useEffect(() => {
    const timer = window.setInterval(() => setTime(config.mapMode==='network'?runtime.current.elapsed:Math.max(0, 90 - runtime.current.elapsed)), 100);
    return () => window.clearInterval(timer);
  }, [config.mapMode]);

  const handleRadio = useCallback((command: RadioCommand) => {
    const state = runtime.current;
    if (state.result !== "playing") return;
    state.command = command;
    state.tacticalCommand = nextTacticalCommand(state.tacticalCommand, command);
    if (command !== "request-pit") { missBlockade(state.blockade,"新指令取消原補位");state.commandAt = state.elapsed; state.supportArrivedFor = [0, 0]; state.blockade = makeBlockade(); cancelPursuitAttempt(state.pursuitEvents,state.successfulContacts,state.commandAt); }
    updateRadioFeedback(state, { command, phase: "received", message: `${COMMAND_LABELS[command]}・已接收` });
    setRadio(state.radioFeedback);
    if (command === "request-pit") {
      state.authorizationRequested = true;
      refreshPitAuthorization(state, config, state.suspect, true);
      setHud(current=>({...current,authorizationExpires:state.authorizationExpires}));
      setPolicy({ authorization: state.authorization, reason: state.authorizationReason });
      updateRadioFeedback(state, { command, phase: "completed", message: `指揮中心已接收並完成評估：${state.authorization.toUpperCase()} — ${state.authorizationReason}` });
      setRadio(state.radioFeedback);
    } else if (command === "terminate") {
      state.authorizationRequested = false;
      state.authorization = "terminate";
      state.authorizationReason = "玩家依公共安全風險主動終止追逐";
      state.result = "failed";
      state.outcome = "failed";
      logRuntimeEvent(state, "玩家下令終止追逐");
      updateRadioFeedback(state, { command, phase: "completed", message: "終止追逐・已接收並執行，所有單位停止任務" });
      setRadio(state.radioFeedback);
      setPolicy({ authorization: state.authorization, reason: state.authorizationReason });
      setDebrief({
        attempts: state.attempts,
        successfulContacts: state.successfulContacts,
        unsafeContacts: state.unsafeContacts,
        suspectDriveability: vehicleDriveability(state.suspectDamage),
        events: [...state.eventLog],
      });
      setOutcome("failed");
      setSummaryReason('本局由玩家終止。');
      setDiagnostics(structuredClone(state.diagnostics));
      setResult("failed");
    } else {
      const labels: Record<Exclude<RadioCommand, "request-pit" | "terminate">, string> = {
        "prepare-pit": "後援保持距離，準備 PIT",
        "move-up": "第二單位正在靠近",
        "block-front": "後援封鎖已待命，嫌犯減速後自動進場",
        "take-primary": "02 接替領追，PIT 仍由玩家執行",
      };
      logRuntimeEvent(state, labels[command]);
    }
  }, [config]);

  const restart = () => {
    keys.current.clear();
    setProblemReport('');
    setCopyStatus('');
    runtime.current = makeV2Runtime(config);
    setHud({
      driving: makePlayerDriving(),
      radioFeedback: null,
      tacticalCommand: null,
      contactFeedback: null,
      authorizationExpires: 0,
      missionStage: "playing",
      control: initialControl(),
      heldFor: 0, practicalFor: 0,
      speed: 0,
      distance: 32,
      targetBearing: 0,
      pit: 0,
      suspectDriveability: 1,
      suspectStatus:'動力及轉向可用',supportStatus:['動力及轉向可用','動力及轉向可用'],disabledFor:0,
      playerDriveability: 1,
      biome: config.scene,
      roadIndex: 0,
      authorization: "unknown",
      authorizationReason: "按住 Q，選擇「請求 PIT 授權」",
      assignments: coordinatePursuit({ pitQualified: false, suspectStopped: false, suspectDriveable: true, playerDriveability: 1 }),
    });
    setTime(config.mapMode==='network'?0:90);
    setDiagnostics(makeDiagnostics('mission',JSON.stringify(config)));
    setSummaryReason('');
    setShowEvents(false);
    setRadio(null);
    setCameraMode("chase");
    setOutcome("playing");
    setResult("playing");
    setPolicy({ authorization: "unknown", reason: "按住 Q，選擇「請求 PIT 授權」" });
    setDebrief({ attempts: 0, successfulContacts: 0, unsafeContacts: 0, suspectDriveability: 1, events: [] });
    setRunId((value) => value + 1);
  };

  const elapsed=config.mapMode==='network'?time:90-time;
  const authorization = policy.authorization==='authorized' && hud.authorizationExpires<elapsed ? 'hold' : policy.authorization;
  const quality = QUALITY_SETTINGS[config.quality ?? "high"];
  const resultCopy = OUTCOME_COPY[result === "paused" ? "paused" : outcome];
  const policyClass = authorization === "authorized" ? "authorized" : authorization === "unknown" ? "unknown" : "restricted";
  const mapCode = initialRuntime.road.code;

  return <main className="game-shell">
    <Canvas shadows={config.quality !== "low"} camera={{ fov: 56, near: .1, far: 430 }} dpr={quality.dpr} gl={{ antialias: config.quality !== "low" }}>
      <ChaseScene
        key={runId}
        config={config}
        runtime={runtime}
        keys={keys}
        cameraMode={cameraMode}
        paused={result !== "playing"}
        onUpdate={(data) => {
          setHud(data);
          setDiagnostics(structuredClone(runtime.current.diagnostics));
          setRadio(data.radioFeedback);
          setPolicy({ authorization: data.authorization, reason: data.authorizationReason });
        }}
        onFinish={(data) => {
          const state = runtime.current;
          setDiagnostics(structuredClone(state.diagnostics));
          setSummaryReason(data.outcome==='practical'?'警方已穩定控制車頭及車尾。':data.outcome==='contained'?'已達穩定封鎖條件。':data.outcome==='disabled'?'失能車已停穩，警方在場確認滿 1.2 秒。':`時間結束時未完成攔停：${state.control.reason}。此項是最後量測狀態，不能單憑逾時判定操作錯誤。`);
          setDebrief({
            attempts: state.attempts,
            successfulContacts: state.successfulContacts,
            unsafeContacts: state.unsafeContacts,
            suspectDriveability: vehicleDriveability(state.suspectDamage),
            events: [...state.eventLog],
          });
          setOutcome(data.outcome);
          setResult(data.result);
        }}
      />
    </Canvas>
    <div className="game-vignette" />
    <header className="game-top">
      <div className="game-logo"><b>PIT</b> UNIT V2</div>
      <div className="objective"><small>TRAINING OBJECTIVE</small><strong>攔停嫌犯 · 執行 PIT 前須取得授權</strong></div>
      <button onClick={togglePause} aria-label="暫停遊戲">Ⅱ</button>
    </header>
    <section className="hud-speed">
      <span>{Math.round(hud.speed * 3.6)}</span><small>KM/H</small>
      <i style={{ "--speed": Math.min(100, hud.speed / VEHICLES[config.vehicle].maxSpeed * 100) + "%" } as React.CSSProperties} />
      {result === "playing" && <div className="driving-controls">
        <div>油門 {Math.round(hud.driving.throttle*100)}% · {hud.driving.handbrake ? "手煞車已啟用" : hud.driving.cruise ? `巡航 ${Math.round(hud.driving.target)} km/h` : "巡航關閉"}</div>
        <button onClick={() => runtime.current.driving.commands.push("toggle")}  aria-pressed={hud.driving.cruise||hud.driving.handbrake}>F 巡航／手煞車</button>
        <button disabled={!hud.driving.cruise} onClick={() => runtime.current.driving.commands.push("down")} aria-label="降低巡航速度">[ −5</button>
        <button disabled={!hud.driving.cruise} onClick={() => runtime.current.driving.commands.push("up")} aria-label="提高巡航速度">] +5</button>
        <div className="driving-reason">{hud.driving.reason}</div>
      </div>}
    </section>
    <section className="hud-timer"><small>{config.mapMode==='network'?'經過時間':'TIME REMAINING'}</small><strong>{Math.floor(time / 60).toString().padStart(2, "0")}:{Math.floor(time % 60).toString().padStart(2, "0")}</strong></section>
    <div className={initialRuntime.road.network ? "hud-right hud-right--network" : "hud-right"}>
    <section className="hud-target">
      <small>TARGET / {hud.biome.toUpperCase()}</small><strong>{hud.distance.toFixed(1)} M</strong>
      <PlayerStatus driving={hud.driving} details={diagnosticDetails}/>
      <PitDiagnosticPanel data={diagnostics} details={diagnosticDetails}/>
      <label className="diagnostic-toggles"><input type="checkbox" checked={diagnosticDetails} onChange={e=>setDiagnosticDetails(e.target.checked)}/> 詳細量測</label>
    </section>
    {initialRuntime.road.network&&<Minimap key={runId} network={initialRuntime.road.network} runtime={runtime} enabled={config.navigation!==false}/>}
    <section className="hud-camera"><small>CAMERA</small><strong>{CAMERA_LABELS[cameraMode]}</strong><span>C 切換 · R 快速後看</span></section>
    </div>
    <section className={"hud-policy " + policyClass}>
      <small>PIT AUTHORIZATION · 目前</small><strong>{authorization.toUpperCase()}</strong><span>{authorization!==policy.authorization?'授權已過期，等待重新評估':policy.reason}</span>
      {hud.authorizationExpires > 0 && <span>持續評估中 · 接觸時再次核對</span>}
    </section>
    <section className="hud-units">
      <small>UNIT COORDINATION</small><strong>01 {ROLE_LABELS[hud.assignments.player]}</strong>
      <span>02 {ROLE_LABELS[hud.assignments.unit2]} · 03 {ROLE_LABELS[hud.assignments.unit3]}</span>
      {hud.assignments.unit2==='unavailable'&&<span>02：{hud.supportStatus[0]}</span>}
      {hud.assignments.unit3==='unavailable'&&<span>03：{hud.supportStatus[1]}</span>}
      <span>目前指令：{hud.tacticalCommand ? COMMAND_LABELS[hud.tacticalCommand] : "正常追蹤"}</span>
      {hud.tacticalCommand === "take-primary" && <span>PIT 仍由玩家執行 · Q2 交回主追</span>}
      <i>嫌犯車況 {Math.round(hud.suspectDriveability * 100)}% · {hud.suspectStatus}</i>
      {hud.missionStage === "stopped-mobile" && <span>有效 PIT 已確認 · 尚待完成控制</span>}
      {hud.missionStage === "escaped-containment" && <span>嫌犯再次逃逸 · 保持追蹤</span>}
      <span className="control-reason">攔停：{hud.practicalFor>0?'前後受限，確認實質控制中':hud.control.reason}</span>
      {(hud.practicalFor>0||hud.disabledFor>0||hud.heldFor>0)&&<ControlProgress hud={hud}/>}
    </section>
    {cameraMode === "auto" && hud.distance > CAMERA_SETTINGS.helicopterFocusDistance && <div
      className="target-direction"
      style={{ "--target-bearing": `${hud.targetBearing}rad` } as React.CSSProperties}
      aria-label="嫌犯位於直升機畫面外"
    ><i>↑</i><span>嫌犯在畫面外</span></div>}
    <div className="map-code">MAP {mapCode}</div>
    <div className="game-controls"><kbd>↑</kbd> 加速 · <kbd>↓</kbd> 煞車 · <kbd>←</kbd><kbd>→</kbd> 轉向 · <kbd>C</kbd> 視角 · <kbd>Q</kbd> 無線電 · <kbd>P</kbd> 暫停</div>
    <RadioCommandWheel disabled={result !== "playing"} onCommand={handleRadio} />
    {result === "playing" && hud.contactFeedback && elapsed - hud.contactFeedback.at < 4 && <div className={"contact-feedback contact-feedback--" + hud.contactFeedback.classification} role="status" aria-live="polite">{hud.contactFeedback.message}</div>}
    {result === "playing" && <div className={`radio-feedback radio-feedback--${radio?.phase ?? "idle"}`} role="status" aria-live="polite" aria-atomic="true">{radio && elapsed - radio.at < 8 ? `先前通訊 ${radio.at.toFixed(1)}s：${radio.message}${radio.command==='request-pit'?'（目前狀態以左上授權為準）':''}` : ""}</div>}
    {result !== "playing" && <div className="result-overlay"><div className={"result-card result-card--" + result}>
      <span>{resultCopy.eyebrow}</span><h2>{resultCopy.title}</h2><p>{result === "failed" && debrief.successfulContacts > 0 ? "有效 PIT 已記錄，但未在時限內完成失能或包圍控制。" : resultCopy.detail}</p>
      {result !== "paused" && <div className="debrief-grid">
        <span>PIT 嘗試 <b>{debrief.attempts}</b></span><span>有效接觸 <b>{debrief.successfulContacts}</b></span>
        <span>未授權／不安全 <b>{debrief.unsafeContacts}</b></span><span>嫌犯車況 <b>{Math.round(debrief.suspectDriveability * 100)}%</b></span>
      </div>}
      {result !== 'paused'&&<div className="debrief-summary"><PitDiagnosticPanel data={diagnostics}/><p>{summaryReason}</p></div>}
      {result !== 'paused'&&<button className="debrief-toggle secondary" aria-expanded={showEvents} onClick={()=>setShowEvents(v=>!v)}>{showEvents?'收合事件紀錄':'展開事件紀錄'}</button>}
      {result !== "paused" && showEvents && <ol className="debrief-log">{debrief.events.map((event, index) => <li key={event + "-" + index}>{event}</li>)}</ol>}
      {result !== "paused" && <p className="pit-grade">PIT 評估：{debrief.successfulContacts > 0 ? "已記錄合格 PIT" : "本局未完成有效 PIT"}{debrief.unsafeContacts > 0 ? "；另有未授權／不安全接觸，攔停成功不抵銷違規" : ""}。</p>}
      <div className="debrief-actions">
        {result === "paused" ? <button onClick={togglePause}>繼續任務</button> : <button onClick={restart}>相同地圖再試一次</button>}
        {result === "paused" && <button className="secondary" onClick={async()=>{
          try {
            if(!navigator.clipboard?.writeText)throw new Error('clipboard unavailable');
            await navigator.clipboard.writeText(problemReport);
            setCopyStatus('已複製，可以貼到對話。');
          } catch {
            setCopyStatus('無法自動複製，請選取下方文字後手動複製。');
          }
        }}>複製問題資料</button>}
        <button className="secondary" onClick={onExit}>返回設定</button>
      </div>
      {result === "paused" && copyStatus && <p role="status">{copyStatus}</p>}
      {result === "paused" && copyStatus.startsWith('無法') && <textarea aria-label="問題資料" readOnly value={problemReport} onFocus={event=>event.currentTarget.select()} style={{width:'100%',height:140}} />}
    </div></div>}
  </main>;
}

function ControlProgress({hud}:{hud:V2HudData}){
  const seconds=hud.practicalFor||hud.disabledFor||hud.heldFor;
  const goal=hud.practicalFor?PRACTICAL_HOLD:hud.disabledFor?CONTROL.disabledHold:CONTROL.hold;
  return <span className="control-reason"><progress aria-label="攔停確認" value={seconds} max={goal} style={{width:'40%'}}/> {Math.floor(seconds*10)/10} / {goal} 秒（{Math.min(99,Math.floor(seconds/goal*100))}%）</span>;
}
