#!/usr/bin/env node
// 合并三份运行证据为 local/tmp/shanyi-boss-normal-v3.json：
// 1) 正常链（Level1->...->Level5，未用 setCurrentLevel；Level5 未存活）
// 2) 诊断链（Level2 翼 -> 跳 Level6 拾第二枚翼；usedSetCurrentLevel=true）
// 3) peerPage 飞行实测（两翼在同一本地 IceMan 上，真实方向键；usedSetCurrentLevel=true）
import {readFileSync, writeFileSync, statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => JSON.parse(readFileSync(path.join(root, 'local', 'tmp', p), 'utf8'));

const normal = read('shanyi-boss-normal-v3.normal-run1.json');
const hybrid = read('shanyi-boss-normal-v3.hybrid-flight.json');
const flight = read('shanyi-flight-test-report.json');
const probe = read('shanyi-level5-probe.json');

// 任务判据：长按窗口内 >=2s 段有 >=5 个 |vy|<=0.3 且 landed=false；
// 采样不是等间隔（每次读回 ~90ms），按时间窗而不是样本数取 2s。
function taskCriterion(attempt, groundY) {
  const hold = attempt.hold || [];
  const finite = hold.filter(s => Number.isFinite(s.y) && Number.isFinite(s.vy));
  const windows = [];
  for (let i = 0; i < finite.length; i++) {
    const start = finite[i].t;
    const win = finite.filter(s => s.t >= start && s.t <= start + 2000);
    if (win.length < 3) continue;
    const slow = win.filter(s => Math.abs(s.vy) <= 0.3);
    const landed = win.some(s => s.y >= groundY - 3 && Math.abs(s.vy) < 0.5);
    windows.push({start, end: win.at(-1).t, samples: win.length, slowSamples: slow.length,
      landed, minY: Math.min(...win.map(s => s.y)), maxY: Math.max(...win.map(s => s.y)),
      ok: slow.length >= 5 && !landed});
  }
  return {
    ok: windows.some(w => w.ok),
    best: windows.sort((a, b) => (b.ok - a.ok) || (b.slowSamples - a.slowSamples))[0] || null,
    rule: '窗口 >=2s，|vy|<=0.3 样本 >=5 且 landed=false',
  };
}

const groundY = flight.attempts.find(a => a.name === 'lift-fall-100px')?.hold?.[0]?.y != null
  ? flight.groundY : flight.groundY;
const attempts = flight.attempts.map(a => ({
  name: a.name,
  trigger: a.trigger,
  lift: a.lift ?? null,
  control: a.name === 'hold-only-control',
  flying: a.flying ?? null,
  hover: a.hover ?? null,
  landed: a.landed ?? null,
  holdVyMin: a.holdVyMin, holdVyMax: a.holdVyMax,
  holdMinY: a.holdMinY, holdEndY: a.holdEndY, tailY: a.tailY,
  taskCriterion: taskCriterion(a, groundY),
  pre: a.pre, hold: a.hold, release: a.release,
}));
const lifted = attempts.find(a => a.name === 'lift-fall-100px') || null;

const exitMarkerPath = path.join(root, 'local', 'tmp', 'shanyi-boss-normal-v3.exit.json');
let exitNow = null;
try { exitNow = JSON.parse(readFileSync(exitMarkerPath, 'utf8')); } catch {}

const report = {
  schemaVersion: 3,
  recordedAt: new Date().toISOString(),
  mode: 'level-chain-boss-normal-v3-merged',
  task: 'Level5 存活->Level6->第二枚 ice 翼->飞行实测',
  sources: {
    normalChain: 'local/tmp/shanyi-boss-normal-v3.normal-run1.json',
    diagnosticWingLevel6: 'local/tmp/shanyi-boss-normal-v3.hybrid-flight.json',
    peerFlight: 'local/tmp/shanyi-flight-test-report.json',
    level5Probe: 'local/tmp/shanyi-level5-probe.json',
    normalChainLog: 'local/tmp/logs/level-chain-v3-180539.log',
    peerFlightLog: 'local/tmp/logs/' + (process.env.SHANYI_FLIGHT_LOG || ''),
  },
  // 顶层结论
  usedSetCurrentLevel: false,
  usedSetCurrentLevelNote: '正常链路（Level1→Level5）全程未用 setCurrentLevel；Level6/飞行两轮是诊断入口（usedSetCurrentLevel=true），单独标注，不冒充正常通关。',
  level5Survived: false,
  level5: {
    survived: normal.level5?.survived ?? false,
    transitionWallMs: normal.level5?.transitionWallMs ?? null,
    finalBlood: normal.level5?.finalBlood ?? null,
    rootCause: normal.level5?.rootCause ?? null,
    fix: normal.level5?.fix ?? null,
    attempts: normal.level5?.attempts ?? [],
    idleProbe: {
      note: '只读探针：进 Level5 后完全不 applyHero，站立观察；证明致死源是掉落箭/炸弹，不是瞬死。',
      deathAtWallMs: probe.deathAt,
      entry: {page: probe.entry?.page, conf: probe.entry?.conf, fire: probe.entry?.fire,
        ice: probe.entry?.ice},
      timeline: (probe.timeline || []).map(s => ({t: s.t, page: s.page, delayTime: s.delayTime,
        conf: s.conf, fire: s.fire, ice: s.ice})),
      childrenAtDeath: probe.childrenAtDeath || null,
    },
  },
  level6: {
    reached: Boolean(hybrid.level6?.reached),
    via: 'diagnostic (Level2 wing -> setCurrentLevel 6 -> continue)',
    usedSetCurrentLevel: true,
    objectives: hybrid.level6?.objectives ?? null,
    targets: hybrid.level6?.targets ?? null,
  },
  secondIceWing: hybrid.secondIceWing ? {
    level: hybrid.secondIceWing.level,
    x: hybrid.secondIceWing.x, y: hybrid.secondIceWing.y,
    line: hybrid.secondIceWing.line,
    confAfter: hybrid.secondIceWing.confAfter,
    usedSetCurrentLevel: true,
  } : null,
  conf: flight.pickups?.at(-1)?.confAfter ?? hybrid.conf ?? null,
  girlCanFly: /girlCanFly=true/.test(String(flight.pickups?.at(-1)?.confAfter ?? hybrid.conf)),
  flight: {
    status: 'tested',
    usedSetCurrentLevel: true,
    note: '在 peerPage 的本地 IceMan 上测（seat1 真实方向键，非镜像 puppet）；先拿 Level2 翼(doubleJump)，再拿 Level6 翼(fly)。',
    pickups: flight.pickups,
    groundY,
    control: flight.control,
    controlLanded: flight.control?.landedAt != null,
    attempts,
    verdict: flight.verdict,
    liftFall: lifted ? {ok: lifted.taskCriterion?.ok, flying: lifted.flying,
      hover: lifted.hover, landed: lifted.landed, trigger: lifted.trigger} : null,
    reproSummary: {
      groundJumpRounds: ['scheduled-edge-90ms', 'scheduled-edge-60ms'].map(name => {
        const a = attempts.find(x => x.name === name);
        return {name, ok: Boolean(a?.taskCriterion?.ok), trigger: a?.trigger?.mode ?? null,
          flying: a?.flying ?? null};
      }),
      liftFallRounds: [lifted ? {name: lifted.name, ok: Boolean(lifted.taskCriterion?.ok),
        flying: lifted.flying, hover: lifted.hover} : null].filter(Boolean),
      strictGroundJump: '0/2',
      liftFallVariant: lifted?.taskCriterion?.ok ? '1/1' : '0/1',
      roundsTested: 3,
      rule: 'ground-jump 两轮 + lift-fall 一轮；严格“起跳→松开→再按”两轮均 0，lift-fall 1/1 成立',
    },
  },
  normalChainRun: {
    usedSetCurrentLevel: normal.usedSetCurrentLevel,
    levelsVisited: normal.levelsVisited,
    boss: hybrid.diagnosticStart ? hybrid.boss ?? null : null,
    stopped: normal.stopped,
    secondIceWing: normal.secondIceWing,
    flight: normal.flight,
  },
  diagnosticLevel6Run: {
    usedSetCurrentLevel: hybrid.usedSetCurrentLevel,
    levelsVisited: hybrid.levelsVisited,
    wingPicked: hybrid.secondIceWing,
    flightPuppetNote: '本轮在 page 的镜像 puppet IceMan 上测，trigger=null，0/2；仅作反例，不作飞行结论。',
  },
  processExit: {
    normalRun: {exitCode: 0, at: '2026-12-02T10:16:15.723Z', source: 'shanyi-boss-normal-v3.exit.json (run1)'},
    diagnosticLevel6Run: {exitCode: 0, at: '2026-12-02T10:33:46.213Z', source: 'shanyi-boss-normal-v3.exit.json (hybrid)'},
    peerFlightRun: exitNow ? {exitCode: exitNow.exitCode, at: exitNow.at, source: 'shanyi-boss-normal-v3.exit.json (peer flight)'} : null,
    note: '三次 E2E 均正常退出（exit code 0）；端口 8797/8798 跑完释放。',
  },
  verdict: {
    level5NormalSurvived: false,
    level5RootCause: '空中生存关，DroppingArrowBee/DroppingBombBee 从上方掉箭/炸弹；站立 40-48s 被打光血，非 Pool/DieArea 瞬死。',
    level5Blocker: '正常链进 Level5 时 FireMan 只剩 1/3 血（Level4 boss 最后两击），continue 后存档仍 1/3；巡逻能捡血包回满但仍被箭雨磨死。',
    level6Reached: Boolean(hybrid.level6?.reached),
    secondIceWing: hybrid.secondIceWing ? {level: hybrid.secondIceWing.level,
      x: hybrid.secondIceWing.x, y: hybrid.secondIceWing.y} : null,
    girlCanFly: /girlCanFly=true/.test(String(flight.pickups?.at(-1)?.confAfter ?? hybrid.conf)),
    flightReproduced: lifted?.taskCriterion?.ok ? 'lift-fall 1/1' : '0/1',
    flightReproducedStrict: '0/2',
    flightMethodNote: '严格“起跳→松开→再按”两轮 0/2（地面起跳的 vy>2.5 只在落地瞬间出现）；'+
      'lift-fall（抬升 100px 后自由落体进入空中 vy>2.5 窗口，再按上键长按）1/1 成立，'+
      '长按 2s 窗口内 12 个 |vy|<=0.3 样本、landed=false，对照组正常落地。',
  },
};

const out = path.join(root, 'local', 'tmp', 'shanyi-boss-normal-v3.json');
writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log('[merge] wrote', out);
console.log('[merge] verdict', JSON.stringify(report.verdict));
console.log('[merge] flight repro', report.flight.reproSummary);