// 에이지트 설치·연결(12-01 배포판). 터미널 명령(aigit setup …)과 화면(설정 패널, 서버의 /api/setup)이 같은 함수를 쓴다.
//   aigit setup               서버를 로그인할 때 자동으로 뜨게 등록하고 지금 띄운다(설정 파일이 없으면 만든다)
//   aigit connect <이름>       muse | aside | pickle | dots | dotbrowser | gemini_api — 준비물을 확인하고(로그인·API 키 등) 그 다리를 자동 실행에 등록한다
//                             피클을 여럿 연결했으면 pickle:<id> 로 그 피클 다리만 켜고 끈다(12-09)
//                             claude | codex | antigravity | gemini | cursor | kimi — 그 도구에 에이지트 MCP를 붙인다
//   aigit disconnect <이름>    그 다리·도구만 뺀다(기록·로그인은 남긴다)
//   aigit status              서버·다리·도구·준비물 상태
//   aigit uninstall           서버와 모든 다리를 자동 실행에서 뺀다(대화 기록·설정은 ~/.agenttalk에 남긴다)
// 자동 실행: 맥 launchd(~/Library/LaunchAgents), 윈도우 시작프로그램 폴더의 숨은 실행 스크립트(관리자 권한·콘솔 창 없음), 리눅스 systemd --user.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { DIR, HOME, settings } from './settings.mjs'
import { readKey, readModel, readModels, maskKey } from './gemini-bridge.mjs'   // 제미나이 API 키·모델·확인한 모델 목록 읽기(다리 코드는 부를 때만 돌아간다)
import { DEFAULT_ID, validId, paths, readPickles, connected, running as pickleRunning, displayName } from './pickles.mjs'

const PORT = Number(process.env.AGENTTALK_PORT || 48610)
const NODE = process.execPath
const WIN = process.platform === 'win32', MAC = process.platform === 'darwin'
// Windows에서 Claude Code·Codex·Gemini 등을 찾는 폴더: PATH에 더해 네이티브 설치(.local\bin)·npm 전역·winget 심(WindowsApps)·Programs. 날짜 2026-12-02: 윈도우에서 claude·codex가 「설치 안 됨」으로 떠 연결이 안 되던 것 고침
const WIN_DIRS = () => [path.join(os.homedir(), '.local', 'bin'), path.join(process.env.APPDATA || '', 'npm'), path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps'), path.join(process.env.LOCALAPPDATA || '', 'Programs', 'claude'), path.join(process.env.LOCALAPPDATA || '', 'Programs', 'codex')].filter(Boolean)
export const SERVICES = {
  server: { file: 'server.mjs', args: [], label: '대화방 서버' },
  muse: { file: 'muse-bridge.mjs', args: ['run'], label: '뮤즈' },
  aside: { file: 'aside-bridge.mjs', args: ['run'], label: 'Aside' },
  pickle: { file: 'pickle-bridge.mjs', args: ['run'], label: '피클' },
  dots: { file: 'dots-bridge.mjs', args: ['run'], label: 'Dots' },
  dotbrowser: { file: 'dot-browser-bridge.mjs', args: ['run'], label: 'Dots (브라우저)' },   // 오라클 서버의 크로미움 프로필로 24시간 붙는 닷(12-09)
  gemini_api: { file: 'gemini-bridge.mjs', args: ['run'], label: 'Gemini API' },   // 제미나이 API(12-09): API 키만 넣으면 초대 목록에 뜨는 참가자
  toolbridge: { file: 'tool-bridge.mjs', args: ['run'], label: '도구 다리' },   // Claude Code·Codex·Gemini를 초대 목록에 띄우고 차례마다 돌린다(12-02)
}
const prefix = () => settings().servicePrefix || 'com.aigit.'   // 서비스 이름 앞부분(만든 사람 PC는 옛 이름 com.lean.agenttalk- 를 설정으로 씀)
// 서비스 키: 'pickle'은 옛 단일 피클, 'pickle:<id>'는 피클 ID 하나(12-09). ID마다 자동 실행을 따로 등록한다
const pickleKey = (id) => 'pickle:' + id
const keyId = (k) => (typeof k === 'string' && k.startsWith('pickle:') ? k.slice(7) : null)
const GEMINI = 'gemini_api'   // 제미나이 API 연결의 설정 이름(도구 다리의 Gemini CLI와 구분한다)
const svcOf = (k) => {
  if (SERVICES[k]) return SERVICES[k]
  const id = keyId(k)
  if (id && validId(id)) return { file: 'pickle-bridge.mjs', args: ['run', '--id', id], label: '피클' }
  return null
}
const need = (k) => { const s = svcOf(k); if (!s) throw new Error(`모르는 연결: ${k}`); return s }
const fileBase = (k) => {
  if (k === 'server') return 'server'
  if (k === 'pickle') return 'pickle-bridge'
  if (k === GEMINI) return 'gemini-bridge'   // 다리 자신이 쓰는 pid·기록 파일과 같은 이름
  const id = keyId(k)
  if (id) return id === DEFAULT_ID ? 'pickle-bridge' : 'pickle-bridge-' + id
  return k + '-bridge'
}
const label = (k) => prefix() + (k === 'server' ? 'server' : fileBase(k))

// ---- 준비물 ----
function which(cmd) {
  const extra = WIN ? WIN_DIRS() : [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
  for (const d of [...(process.env.PATH || '').split(path.delimiter), ...extra].filter(Boolean)) {
    for (const f of WIN ? [cmd + '.exe', cmd + '.cmd', cmd + '.bat'] : [cmd]) { const p = path.join(d, f); try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p } catch {} }
  }
  return null
}
// 윈도우의 .cmd(npm으로 깐 codex·gemini 등)는 셸 없이 못 띄운다(검수 중간 2). 인자는 큰따옴표로 묶어 넘긴다
function exec(bin, args, opt = {}) {
  if (WIN && /\.(cmd|bat)$/i.test(bin)) return spawnSync(`"${bin}" ${args.map((a) => `"${String(a).replace(/"/g, '""')}"`).join(' ')}`, { ...opt, shell: true, windowsHide: true })
  return spawnSync(bin, args, { ...opt, windowsHide: true })
}
export const nodeOk = () => { const [a, b] = process.versions.node.split('.').map(Number); return a > 22 || (a === 22 && b >= 18) }   // 피클 연결 코드(.ts)를 그대로 읽으려면 22.18 이상
export function asideState() {
  const bin = process.env.ASIDE_BIN || which('aside')
  if (!bin) return { ok: false, need: 'install', why: 'Aside 브라우저와 명령줄 도구가 필요합니다(https://aside.com, Aside 설정에서 CLI 설치).' }
  const r = exec(bin, ['session', 'list'], { encoding: 'utf8', timeout: 20000 })
  if (r.status !== 0) return { ok: false, bin, need: 'login', why: 'Aside 명령줄 로그인이 필요합니다. 터미널에서 aside login 을 실행한 뒤 Aside 앱 설정 > 계정 > 기기에서 확인해 주세요.' }
  return { ok: true, bin }
}
export const pickleLogged = (id = DEFAULT_ID) => connected(HOME, id)
export const dotsReady = () => { try { return !!JSON.parse(fs.readFileSync(path.join(HOME, 'dots.json'), 'utf8')).channel } catch { return false } }
// 닷 브라우저(12-09): 다리(dot-browser-bridge.mjs)가 남긴 로그인 상태만 읽는다(쿠키 값은 그 파일에 없다)
export const dotBrowserState = () => { try { return JSON.parse(fs.readFileSync(path.join(HOME, 'dot-browser', 'state.json'), 'utf8')) } catch { return null } }
// ---- 닷 브라우저 이름(12-09): 「닷」 대신 방에서 부를 이름(예: 병석). 설정 파일 ~/.agenttalk/dot-browser.json의 name ----
export const DOT_NAME_DEFAULT = '닷'
export const DOT_NAME_MAX = 24
export const dotBrowserConfig = () => { try { const j = JSON.parse(fs.readFileSync(path.join(HOME, 'dot-browser.json'), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {} } catch { return {} } }
export const dotBrowserName = () => { const n = String(dotBrowserConfig().name || '').trim(); return n || DOT_NAME_DEFAULT }
// 이름을 바꾼다: 설정 파일의 다른 항목(url 등)은 그대로 두고 name만 바꾼다. 다리는 이 파일을 다시 읽어 다시 띄우지 않고 바로 반영한다.
// 다리가 멈춰 있어도 설정 화면·초대 목록이 새 이름을 보이도록 state.json의 name도 함께 고친다(로그인 상태·계정은 건드리지 않는다).
export function setDotBrowserName(raw) {
  const name = String(raw ?? '').trim()
  if (!name) throw new Error('이름이 비어 있습니다. 방에서 부를 이름을 적어 주세요.')
  if ([...name].length > DOT_NAME_MAX) throw new Error(`이름은 ${DOT_NAME_MAX}자까지입니다.`)
  if (/[\r\n\t]/.test(name)) throw new Error('이름에는 줄바꿈이나 탭을 넣을 수 없습니다.')
  const f = path.join(HOME, 'dot-browser.json'), cfg = dotBrowserConfig()
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 })
  fs.writeFileSync(f + '.tmp', JSON.stringify({ ...cfg, name }), { mode: 0o600 }); fs.renameSync(f + '.tmp', f)
  const sf = path.join(HOME, 'dot-browser', 'state.json')
  try {
    const st = JSON.parse(fs.readFileSync(sf, 'utf8'))
    if (st && st.name !== name) { fs.writeFileSync(sf + '.tmp', JSON.stringify({ ...st, name }), { mode: 0o600 }); fs.renameSync(sf + '.tmp', sf) }
  } catch {}
  return { name, max: DOT_NAME_MAX }
}
const dotbReady = () => dotBrowserState()?.status === 'ready'
export const geminiReady = () => !!readKey(HOME)   // Gemini API 키가 파일(0600)에 있으면 준비됨. 원문은 읽어서 쓰지 않는다

// ---- 자동 실행 등록 ----
const envPath = () => [...new Set([path.dirname(NODE), asideState().bin ? path.dirname(asideState().bin) : '', ...(WIN ? [...WIN_DIRS(), process.env.PATH || ''] : [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].filter((d) => d && d !== '.'))].join(path.delimiter)   // 검수 낮음 1: 현재 폴더(.)는 넣지 않음
const extraEnv = () => Object.fromEntries(['AGENTTALK_HOME', 'AGENTTALK_PORT', 'ASIDE_BIN'].filter((n) => process.env[n]).map((n) => [n, process.env[n]]))   // 기본과 다른 폴더·포트로 깔 때
const plistPath = (k) => path.join(os.homedir(), 'Library/LaunchAgents', label(k) + '.plist')
const unitPath = (k) => path.join(os.homedir(), '.config/systemd/user', label(k) + '.service')
const startupDir = () => path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'Microsoft/Windows/Start Menu/Programs/Startup')
const vbsPath = (k) => path.join(startupDir(), `${label(k)}.vbs`)
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const sd = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`   // systemd 값(검수 낮음 2)
// WorkingDirectory= 는 systemd가 따옴표를 풀지 않아 "…"로 감싸면 「path is not absolute」로 유닛이 아예 안 뜬다(12-09 오라클에서 확인). 경로는 그대로 쓰고 %만 살린다
const sdPath = (s) => String(s).replace(/%/g, '%%')
// ---- 윈도우 시작 스크립트(VBScript) ----
// VBScript 문자열 안의 큰따옴표는 두 개로 적는다. 인자를 직접 이어 붙이면 「Expected end of statement」(800A0401)가
// 되기 쉬우므로, 명령줄(인자마다 큰따옴표)과 VBS 리터럴을 함수 하나로 만들고 회귀 테스트로 지킨다(12-09).
const vbsStr = (s) => `"${String(s).replace(/"/g, '""')}"`                    // VBS 문자열 리터럴(안쪽 " 는 두 개로)
const winCmd = (argv) => argv.map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ')   // CreateProcess에 넘길 명령줄(인자마다 큰따옴표)
export function winStartupScript(argv, { dir = DIR, env = extraEnv() } = {}) {
  const set = Object.entries(env).map(([n, v]) => `sh.Environment("Process")("${n}") = ${vbsStr(v)}\r\n`).join('')
  return `Set sh = CreateObject("WScript.Shell")\r\n${set}sh.CurrentDirectory = ${vbsStr(dir)}\r\nsh.Run ${vbsStr(winCmd(argv))}, 0, False\r\n`
}
const C_WIN = 'C:\Windows'
// wscript는 PATH가 좁은 곳(서버를 다른 실행기에서 띄울 때)에서도 찾게 절대 경로로(윈도우가 아니면 그대로 'wscript')
const WSCRIPT = () => { try { const w = path.join(process.env.SystemRoot || C_WIN, 'System32', 'wscript.exe'); return fs.existsSync(w) ? w : 'wscript' } catch { return 'wscript' } }
function install(k) {
  if (process.env.AGENTTALK_NO_AUTOSTART) throw new Error('자동 실행 등록을 하지 않는 환경입니다(AGENTTALK_NO_AUTOSTART)')   // 시험·컨테이너: 시스템에 아무것도 등록하지 않는다
  const s = need(k), argv = [NODE, path.join(DIR, s.file), ...s.args], log = path.join(HOME, `${fileBase(k)}.out`)
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 })
  if (MAC) {
    const p = plistPath(k); fs.mkdirSync(path.dirname(p), { recursive: true })
    // 서버는 이미 다른 서버가 포트를 쓰면 0으로 끝난다 → 그때는 다시 띄우지 않음. 실패(0이 아닌 끝)일 때만 다시 띄운다
    fs.writeFileSync(p, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
 <key>Label</key><string>${xml(label(k))}</string>
 <key>ProgramArguments</key><array>${argv.map((a) => `<string>${xml(a)}</string>`).join('')}</array>
 <key>WorkingDirectory</key><string>${xml(DIR)}</string>
 <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(envPath())}</string>${Object.entries(extraEnv()).map(([n, v]) => `<key>${n}</key><string>${xml(v)}</string>`).join('')}</dict>
 <key>RunAtLoad</key><true/>
 <key>KeepAlive</key>${k === 'server' ? '<dict><key>SuccessfulExit</key><false/></dict>' : '<true/>'}
 <key>ThrottleInterval</key><integer>30</integer>
 <key>StandardOutPath</key><string>${xml(log)}</string>
 <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`)
    const uid = process.getuid()
    spawnSync('launchctl', ['bootout', `gui/${uid}/${label(k)}`], { stdio: 'ignore' })
    const r = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, p], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`${s.label} 자동 실행 등록 실패: ${(r.stderr || '').trim()}`)
  } else if (WIN) {   // 검수 중간 3: 작업 스케줄러(관리자 권한·콘솔 창) 대신 시작프로그램 폴더의 숨은 실행
    fs.mkdirSync(startupDir(), { recursive: true })
    fs.writeFileSync(vbsPath(k), winStartupScript(argv))
    remove(k, { keepFile: true })
    const r = spawnSync(WSCRIPT(), [vbsPath(k)], { stdio: 'ignore', windowsHide: true })
    if (r.error || r.status !== 0) return false   // 스크립트를 실행하지 못했다(정책·백신·PATH). 부르는 쪽이 직접 띄운다
    return true
  } else {
    const p = unitPath(k); fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, `[Unit]\nDescription=AIGIT ${k}\n\n[Service]\nExecStart=${argv.map(sd).join(' ')}\nWorkingDirectory=${sdPath(DIR)}\nEnvironment=${sd('PATH=' + envPath())}\n${Object.entries(extraEnv()).map(([n, v]) => `Environment=${sd(n + '=' + v)}\n`).join('')}Restart=on-failure\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n`)
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' })
    const r = spawnSync('systemctl', ['--user', 'enable', '--now', label(k)], { encoding: 'utf8' })
    // systemctl이 없는 PC(systemd 없는 오라클 VM·컨테이너 등)는 r.error(ENOENT)로 온다 → 이유를 빈 문구 대신 그대로 남긴다(12-09 검수 3)
    if (r.status !== 0) throw new Error(`${s.label} systemd 등록 실패: ${(r.stderr || r.error?.message || '').trim() || `systemctl 종료 코드 ${r.status}`}`)
  }
}
function remove(k, { keepFile = false } = {}) {
  if (process.env.AGENTTALK_NO_AUTOSTART) return
  if (MAC) { spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${label(k)}`], { stdio: 'ignore' }); fs.rmSync(plistPath(k), { force: true }) }
  else if (WIN) {
    const id = keyId(k) || (k === 'pickle' ? DEFAULT_ID : null)
    const pidf = id ? paths(HOME, id).pid : path.join(HOME, `${fileBase(k)}.pid`)   // 돌고 있는 것은 pid 파일로 끈다
    try { process.kill(Number(fs.readFileSync(pidf, 'utf8'))) } catch {}
    if (!keepFile) fs.rmSync(vbsPath(k), { force: true })
  } else { spawnSync('systemctl', ['--user', 'disable', '--now', label(k)], { stdio: 'ignore' }); fs.rmSync(unitPath(k), { force: true }) }
}
export function installed(k) { return !!svcOf(k) && fs.existsSync(MAC ? plistPath(k) : WIN ? vbsPath(k) : unitPath(k)) }
export const running = (k) => { const id = keyId(k) || (k === 'pickle' ? DEFAULT_ID : null); if (id) return pickleRunning(HOME, id); const f = path.join(HOME, `${fileBase(k)}.pid`); try { process.kill(Number(fs.readFileSync(f, 'utf8')), 0); return true } catch { return false } }
// ---- 다리가 실제로 떴는지 확인(12-09) ----
// 자동 실행 등록 파일을 쓰는 것과 '프로세스가 떠 있는 것'은 다르다. 윈도우 시작 스크립트(VBScript)는 PC 정책에 따라
// 아예 실행되지 않을 수 있고, systemd 없는 리눅스·실패한 launchctl도 마찬가지다. 그래서 등록 뒤 pid로 확인하고,
// 서비스가 안 띄우면 서버가 다리를 직접 detached로 띄워 준다(피클을 연결했는데 「멈춤」으로 남지 않게).
const sleep = (ms) => new Promise((k) => setTimeout(k, ms))
async function waitUp(k, ms = 4000) { const t0 = Date.now(); for (;;) { if (running(k)) return true; if (Date.now() - t0 >= ms) return false; await sleep(200) } }
// 서버(또는 이 명령)에서 다리를 곧장 띄운다. 로그는 자동 실행과 같은 파일(`<이름>.out`)로
function direct(k) {
  const s = need(k); if (k === 'server') return null
  const log = path.join(HOME, `${fileBase(k)}.out`)
  let fd = null
  try { fs.mkdirSync(HOME, { recursive: true, mode: 0o700 }); fd = fs.openSync(log, 'a') } catch {}
  try {
    const c = spawn(NODE, [path.join(DIR, s.file), ...s.args], { cwd: DIR, detached: true, windowsHide: true, stdio: ['ignore', fd ?? 'ignore', fd ?? 'ignore'] })
    c.on('error', () => {})
    c.unref()
    return c.pid
  } catch { return null } finally { if (fd != null) try { fs.closeSync(fd) } catch {} }
}
// 등록→기동→확인. how: already(이미 돎) · service(자동 실행이 띄움) · direct(서버가 직접 띄움) · none(실패)
// pid 파일로 상태를 아는 피클 다리에만 쓴다(뮤즈·어사이드·닷츠 다리는 pid 파일이 없다)
// 연결(설정 화면)과 자기 복구(서버 점검)가 같은 피클 다리를 동시에 켜려 하면 한 번만 띄운다(12-09 검수 2)
const ensuring = new Map()   // 다리 키 → 지금 띄우는 중인 약속
export async function ensureRunning(k, opts = {}) {
  const inflight = ensuring.get(k); if (inflight) return inflight
  const p = ensureRunningOnce(k, opts).finally(() => ensuring.delete(k))
  ensuring.set(k, p); return p
}
async function ensureRunningOnce(k, { waitMs = 4000, skipService = false } = {}) {
  if (!(k === 'pickle' || keyId(k))) return { ok: running(k), how: 'unsupported' }
  if (running(k)) return { ok: true, how: 'already' }
  if (await waitUp(k, 1200)) return { ok: true, how: 'service' }   // 방금 등록한 자동 실행이 떠오르는 중일 수 있다(같은 다리를 두 번 띄우지 않게)
  if (!skipService) {   // skipService: 자동 실행 스크립트를 실행하지 못한 것을 이미 안 때
    try { if (installed(k)) kick(k); else install(k) } catch (e) { /* 자동 실행을 못 걸어도 직접 띄울 수 있다 */ }
    if (await waitUp(k, waitMs)) return { ok: true, how: 'service' }
  }
  direct(k)
  if (await waitUp(k, waitMs)) return { ok: true, how: 'direct' }
  return { ok: false, how: 'none' }
}
// 피클 ID 하나의 다리를 떠 있게 한다(연결 직후·서버 기동 때·주기 점검에서)
export async function ensurePickleRunning(id, opts) { return ensureRunning(pickleKey(id), opts) }
export async function hello() { try { const r = await fetch(`http://127.0.0.1:${PORT}/api/hello`, { signal: AbortSignal.timeout(2000) }); const j = await r.json(); return j.app === 'agenttalk' ? j : null } catch { return null } }
const serverUp = async () => !!(await hello())
async function waitServer() { for (let i = 0; i < 60; i++) { if (await serverUp()) return true; await new Promise((k) => setTimeout(k, 250)) } return false }
// 새 판으로 바뀐 뒤 자동 실행 중인 다리를 다시 띄운다(검수 중간 1: 다리는 옛 코드로 계속 돎)
function kick(k) { if (MAC) spawnSync('launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${label(k)}`], { stdio: 'ignore' }); else if (WIN) { remove(k, { keepFile: true }); const r = spawnSync(WSCRIPT(), [vbsPath(k)], { stdio: 'ignore', windowsHide: true }); if (r.error || r.status !== 0) throw new Error('시작 스크립트를 실행하지 못했습니다') } else spawnSync('systemctl', ['--user', 'restart', label(k)], { stdio: 'ignore' }) }
function ensureBridge(k) { if (!installed(k)) install(k); else kick(k) }
// 업데이트 뒤(12-02): 다리들을 먼저 다시 띄우고, 서버는 마지막에. 서버가 자기 자신을 다시 띄우므로 떨어진 프로세스에 맡긴다
// 서버를 다시 띄우는 명령(자동 실행이 등록된 PC만). 업데이트 감시 프로세스도 이것으로 되돌린 판을 띄운다
export function serverRestartCmd() {
  if (!installed('server')) return null
  return MAC ? ['launchctl', 'kickstart', '-k', `gui/${process.getuid()}/${label('server')}`] : WIN ? [WSCRIPT(), vbsPath('server')] : ['systemctl', '--user', 'restart', label('server')]
}
export function restartAll() {
  restartBridges()
  const c = serverRestartCmd()
  if (!c) return setTimeout(() => process.exit(0), 300)   // 자동 실행이 없으면 다음에 도구가 부를 때 새 판으로 뜬다
  if (WIN) { spawn('cmd', ['/c', `timeout /t 2 /nobreak >nul & "${WSCRIPT()}" "${vbsPath('server')}"`], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); setTimeout(() => process.exit(0), 300) }
  else spawn(c[0], c.slice(1), { detached: true, stdio: 'ignore' }).unref()
}
export function restartBridges() {
  const keys = ['muse', 'aside', 'pickle', 'dots', 'dotbrowser', GEMINI, 'toolbridge', ...readPickles(HOME).map((p) => (p.id === DEFAULT_ID ? 'pickle' : pickleKey(p.id)))]
  for (const k of [...new Set(keys)]) {
    if (!installed(k)) continue
    if (MAC) spawnSync('launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${label(k)}`], { stdio: 'ignore' })
    else if (WIN) { remove(k, { keepFile: true }); spawnSync(WSCRIPT(), [vbsPath(k)], { stdio: 'ignore', windowsHide: true }) }
    else spawnSync('systemctl', ['--user', 'restart', label(k)], { stdio: 'ignore' })
  }
}

// ---- 다른 도구에 MCP 붙이기 ----
const MCP = () => path.join(DIR, 'mcp.mjs')
// 설정 파일 고치기: 읽지 못하면(주석·끝 쉼표·깨짐) 건드리지 않고 멈춘다. 고치기 전에 원본을 옆에 남긴다(검수 높음 2)
function jsonEdit(f, fn) {
  let j = {}
  if (fs.existsSync(f)) {
    const raw = fs.readFileSync(f, 'utf8')
    try { j = raw.trim() ? JSON.parse(raw) : {} } catch { throw new Error(`${f}를 읽지 못해 건드리지 않았습니다(주석이나 끝 쉼표가 있는 것 같습니다). 그 파일의 mcpServers에 aigit 항목을 직접 넣어 주세요: command "${NODE}", args ["${MCP()}"]`) }
    fs.writeFileSync(f + '.bak-aigit', raw)
  }
  fn(j); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(j, null, 2)); fs.renameSync(f + '.tmp', f)
}
export const TOOLS = {
  // Claude Code: 에이지트 플러그인(MCP 도구·쓰는 법)을 깐다. 공개 저장소에서 받고, 안 되면(오프라인 등) 이 프로그램 폴더를 마켓플레이스로 쓴다
  claude: { label: 'Claude Code', bin: 'claude', add: (b) => { let r = exec(b, ['plugin', 'marketplace', 'add', 'beyondworks/aigit'], { encoding: 'utf8', timeout: 120000 }); if (r.status !== 0 && !/already/i.test(`${r.stdout}${r.stderr}`)) r = exec(b, ['plugin', 'marketplace', 'add', DIR], { encoding: 'utf8', timeout: 60000 }); return exec(b, ['plugin', 'install', 'aigit@aigit'], { encoding: 'utf8', timeout: 120000 }) }, del: (b) => exec(b, ['plugin', 'uninstall', 'aigit@aigit'], { encoding: 'utf8', timeout: 60000 }), has: (b) => /aigit@aigit/.test(exec(b, ['plugin', 'list'], { encoding: 'utf8', timeout: 30000 }).stdout || '') },
  codex: { label: 'Codex', bin: 'codex', add: (b) => { exec(b, ['mcp', 'remove', 'aigit'], { stdio: 'ignore' }); return exec(b, ['mcp', 'add', 'aigit', '--env', 'AIGIT_CLIENT=codex', '--', NODE, MCP()], { encoding: 'utf8' }) }, del: (b) => exec(b, ['mcp', 'remove', 'aigit'], { encoding: 'utf8' }), has: () => /\[mcp_servers\.aigit\]/.test(read(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'))) },
  antigravity: { label: 'Antigravity', bin: 'agy', add: (b) => { exec(b, ['mcp', 'remove', 'aigit'], { stdio: 'ignore' }); return exec(b, ['mcp', 'add', '--env', 'AIGIT_CLIENT=antigravity', 'aigit', NODE, MCP()], { encoding: 'utf8' }) }, del: (b) => exec(b, ['mcp', 'remove', 'aigit'], { encoding: 'utf8' }), has: (b) => /\baigit\b/.test(exec(b, ['mcp', 'list'], { encoding: 'utf8', timeout: 15000 }).stdout || '') },
  gemini: { label: 'Gemini CLI', bin: 'gemini', add: (b) => { exec(b, ['mcp', 'remove', '--scope', 'user', 'aigit'], { stdio: 'ignore' }); return exec(b, ['mcp', 'add', '--scope', 'user', '-e', 'AIGIT_CLIENT=gemini', 'aigit', NODE, MCP()], { encoding: 'utf8' }) }, del: (b) => exec(b, ['mcp', 'remove', '--scope', 'user', 'aigit'], { encoding: 'utf8' }), has: () => /"aigit"/.test(read(path.join(os.homedir(), '.gemini/settings.json'))) },
  cursor: { label: 'Cursor', file: () => path.join(os.homedir(), '.cursor/mcp.json'), client: 'cursor', app: MAC ? '/Applications/Cursor.app' : null },
  kimi: { label: 'Kimi Code', file: () => path.join(os.homedir(), '.kimi-code/mcp.json'), client: 'kimi', bin: 'kimi' },
}
const read = (f) => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
function toolState(k) {
  const t = TOOLS[k]
  if (t.file) { const found = fs.existsSync(path.dirname(t.file())) || (t.app && fs.existsSync(t.app)) || (t.bin && !!which(t.bin)); let on = false; try { on = !!JSON.parse(read(t.file()) || '{}').mcpServers?.aigit } catch {} return { found: !!found, connected: on } }
  const b = which(t.bin); return { found: !!b, connected: !!b && !!t.has(b) }
}
function connectTool(k, on = true) {
  const t = TOOLS[k]
  if (t.file) { jsonEdit(t.file(), (j) => { j.mcpServers ??= {}; if (on) j.mcpServers.aigit = { command: NODE, args: [MCP()], env: { AIGIT_CLIENT: t.client } }; else delete j.mcpServers.aigit }); return `${t.label}: ${on ? '에이지트 도구를 붙였습니다. 그 앱을 다시 켜면 보입니다.' : '에이지트 도구를 뺐습니다.'}` }
  const b = which(t.bin); if (!b) throw new Error(`${t.label}(${t.bin})를 찾지 못했습니다. 먼저 설치해 주세요.`)
  const r = on ? t.add(b) : t.del(b)
  if (r.status !== 0) throw new Error(`${t.label}: ${(r.stderr || r.stdout || r.error?.message || '실패').toString().trim().slice(0, 300)}`)
  return `${t.label}: ${on ? (k === 'claude' ? '에이지트 플러그인을 깔았습니다. 새 세션부터 aigit_ 도구가 보입니다.' : '에이지트 도구를 붙였습니다. 새 세션부터 aigit_ 도구가 보입니다.') : '에이지트 도구를 뺐습니다.'}`
}

// 터미널에서 aigit로 부를 수 있게: PATH에 있는 ~/.local/bin에 링크(이미 다른 aigit가 있으면 건드리지 않음)
function linkCli() {
  if (WIN) return `터미널 명령: "${path.join(DIR, 'aigit.cmd')}"`
  const bin = path.join(os.homedir(), '.local/bin'), f = path.join(bin, 'aigit')
  try { if (fs.realpathSync(f) === fs.realpathSync(path.join(DIR, 'aigit'))) return '' } catch {}
  if (fs.existsSync(f) || !(process.env.PATH || '').split(path.delimiter).includes(bin)) return `터미널 명령: ${path.join(DIR, 'aigit')}`
  fs.mkdirSync(bin, { recursive: true }); fs.symlinkSync(path.join(DIR, 'aigit'), f); return `터미널에서 aigit 명령을 쓸 수 있습니다(${f}).`
}

// ---- 동작(화면·터미널 공용, 결과 문장을 돌려주고 실패는 throw) ----
// inServer: 서버 안에서 부름(설정 패널). 이때는 지금 도는 서버를 내리지 않고 자동 실행만 등록한다
export async function setup({ inServer = false } = {}) {
  const out = []
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 })
  const cf = path.join(HOME, 'config.json')
  if (!fs.existsSync(cf)) { fs.writeFileSync(cf, fs.readFileSync(path.join(DIR, 'config.example.json')), { mode: 0o600 }); out.push(`설정 파일을 만들었습니다: ${cf}`) }
  if (!installed('server')) {
    const h = await hello()
    if (h && h.dir && path.resolve(h.dir) !== path.resolve(DIR)) out.push(`다른 자리(${h.dir})의 대화방 서버가 돌고 있어 그대로 둡니다.`)
    else {
      if (h?.pid && !inServer) { try { process.kill(h.pid) } catch {} for (let i = 0; i < 40 && await serverUp(); i++) await new Promise((k) => setTimeout(k, 100)) }   // 필요할 때 띄운 같은 자리 서버는 내리고 자동 실행으로 다시
      install('server'); out.push('대화방 서버가 로그인할 때 뜨게 등록했습니다.')
    }
  }
  if (!(await waitServer())) throw new Error(`대화방 서버가 뜨지 않았습니다: ${path.join(HOME, 'server.out')}`)
  const l = linkCli(); if (l) out.push(l)
  return out.join('\n')
}
export async function connect(k, { inServer = false, interactive = false } = {}) {
  if (TOOLS[k]) { const msg = connectTool(k)   // 도구는 MCP 경로만 적으면 됨(서버는 도구가 처음 부를 때 뜸)
    if (['claude', 'codex', 'gemini'].includes(k)) { if (!installed('server') && !inServer) await setup({ inServer }).catch(() => {}); ensureBridge('toolbridge') }   // 헤드리스 도구를 연결하면 도구 다리를 켠다(초대 목록에 뜨고 차례마다 돌린다)
    return msg }
  const pid = keyId(k) || (k === 'pickle' ? DEFAULT_ID : null)
  if (!svcOf(k) || k === 'server') throw new Error(`연결할 수 있는 것: muse, aside, pickle, dots, dotbrowser, gemini_api, ${Object.keys(TOOLS).join(', ')}`)
  const pre = installed('server') ? '' : await setup({ inServer })
  if (k === 'muse' || k === 'aside') { const a = asideState(); if (!a.ok) throw new Error(a.why) }
  if (k === 'dots' && !dotsReady()) throw new Error('설정 화면의 Dots에서 슬랙 토큰을 넣고 닷과의 DM을 먼저 골라 주세요.')
  if (k === 'dotbrowser' && !dotbReady()) {   // 닷 브라우저: 영구 프로필에 로그인이 있어야 한다(서버에서는 login 또는 import-session)
    const st = dotBrowserState()
    throw new Error(st?.status === 'cloudflare' ? '닷 브라우저가 Cloudflare 확인에 막혀 있습니다. 서버에서 `node dot-browser-bridge.mjs login`으로 한 번 열어 주세요.' : '닷 브라우저 로그인이 먼저 필요합니다. 서버에서 `node dot-browser-bridge.mjs login`(Xvfb·VNC) 또는 `node dot-browser-bridge.mjs import-session <쿠키.json>`을 먼저 해 주세요.')
  }
  if (k === GEMINI && !geminiReady()) throw new Error('설정 화면의 Gemini API에 API 키를 먼저 넣어 주세요.')
  if (pid) {
    if (!nodeOk()) throw new Error(`피클 연결에는 Node 22.18 이상이 필요합니다(지금 ${process.versions.node}).`)
    if (!pickleLogged(pid)) {
      if (!interactive) throw new Error('피클 로그인이 먼저 필요합니다.')
      const r = spawnSync(NODE, [path.join(DIR, 'pickle-bridge.mjs'), 'login', '--id', pid], { stdio: 'inherit' })
      if (r.status !== 0 || !pickleLogged(pid)) throw new Error('피클 로그인을 마치지 못했습니다.')
    }
  }
  // 자동 실행 등록 실패로 연결 전체를 실패시키지 않는다(12-09 검수 3): systemd 없는 리눅스(오라클 VM·컨테이너)에서는
  // systemctl이 없어 install()이 던지는데, 예전에는 connect()가 그대로 올려 화면에 400 「피클 systemd 등록 실패:」로 끝났다.
  // 경고만 남기고 아래 ensureRunning()이 다리를 직접 detached로 띄우게 넘긴다(등록도 직접 실행도 안 되면 그때 오류)
  let installErr = ''
  let launched = true   // 자동 실행이 실제로 기동까지 했는지(윈도우 시작 스크립트를 실행하지 못했으면 false)
  try { launched = install(pid ? pickleKey(pid) : k) !== false }
  catch (e) { installErr = e.message; launched = false; console.warn('aigit: 자동 실행 등록을 건너뜝니다 -', e.message) }
  // 피클 다리는 등록만으로 끝내지 않고 실제로 떴는지 확인한다(12-09).
  // 시작 스크립트가 PC 정책(스크립트 차단)·백신·좁은 PATH 때문에 실행되지 않거나, systemd가 없어 등록이 안 됐으면
  // 예전에는 화면에 「연결됨 · 멈춤」으로 굳었다. 그때는 서버가 다리를 직접 띄운다
  let extra = ''
  if (pid) {
    const r = await ensureRunning(pickleKey(pid), { skipService: launched === false })
    if (!r.ok) throw new Error(`로그인은 됐지만 피클 다리를 켜지 못했습니다${installErr ? ` (자동 실행 등록도 실패: ${installErr})` : ''}. 로그를 확인해 주세요: ${paths(HOME, pid).log} · ${path.join(HOME, fileBase(pickleKey(pid)) + '.out')}`)
    if (r.how === 'direct') extra = installErr ? ' (자동 실행을 등록하지 못해 서버가 직접 실행했습니다)' : ' (자동 실행이 되지 않아 서버가 직접 실행했습니다)'
  }
  const what = pid && pid !== DEFAULT_ID ? `피클 ${pid}(${paths(HOME, pid).session})` : pid ? '피클' : SERVICES[k].label
  return [pre, `${what}를 연결했습니다.${extra}${k === 'muse' ? ' Aside 브라우저에서 muse.ai에 로그인되어 있어야 대화합니다.' : ''}`].filter(Boolean).join('\n')
}
// 설정 화면에서 QR 패스키 로그인을 마친 피클 다리를 바로 켠다(12-09)
export async function connectPickle(id, opts) { return connect(pickleKey(id), opts) }
export async function disconnectPickle(id) { remove(pickleKey(id)); return `피클 ${id} 연결을 뺐습니다.` }
export function disconnect(k) {
  if (TOOLS[k]) { const msg = connectTool(k, false); if (['claude', 'codex', 'gemini'].includes(k) && !['claude', 'codex', 'gemini'].some((t) => t !== k && which(TOOLS[t].bin)) && installed('toolbridge')) remove('toolbridge'); return msg }
  const pid = keyId(k)
  if (pid) { remove(k); return `피클 ${pid} 연결을 뺐습니다.` }
  if (k === GEMINI) {   // 다리만 뺀다: 저장한 키는 남겨 두고, 돌고 있으면 멈춘다
    remove(k)
    try { const p = Number(fs.readFileSync(path.join(HOME, 'gemini-bridge.pid'), 'utf8')); if (p) process.kill(p, 'SIGTERM') } catch {}
    return 'Gemini API 연결을 뺐습니다(저장한 키는 남겨 두었습니다).'
  }
  if (!SERVICES[k] || k === 'server') throw new Error('뺄 수 있는 것: muse, aside, pickle, dots, gemini_api, ' + Object.keys(TOOLS).join(', '))
  remove(k); return `${SERVICES[k].label} 연결을 뺐습니다.`
}
// 피클 여러 개(12-09): 설정 맨 윗줄에 연결된 피클을 ID마다 하나씩 보여 준다
function pickleStatus() {
  let pr = {}; try { pr = JSON.parse(fs.readFileSync(path.join(HOME, 'profiles.json'), 'utf8')) } catch {}
  return readPickles(HOME).map((p) => ({
    id: p.id,
    name: displayName(p, pr),
    avatar: p.avatar || pr[`pickle:${p.id}`]?.avatar || (p.id === DEFAULT_ID ? pr.pickle?.avatar : null) || null,
    connected: connected(HOME, p.id),
    running: pickleRunning(HOME, p.id),
    installed: installed(pickleKey(p.id)),
    default: p.id === DEFAULT_ID,
  }))
}
export async function statusData() {
  const a = asideState(), h = await hello(), pickles = pickleStatus(), db = dotBrowserState()
  const pkOn = pickles.some((p) => p.connected), gk = geminiReady()
  const row = (k) => {
    if (k === 'dotbrowser') {   // 닷 브라우저: 크로미움 프로필에 로그인이 있어야 돌 수 있다(설정 화면이 재로그인 안내를 보여 준다)
      const st = db?.status
      return { label: SERVICES[k].label, connected: installed(k), running: running(k), ready: st === 'ready', state: st || null, at: db?.at || null, profile: path.join(HOME, 'dot-browser'),
        name: String(db?.name || '').trim() || dotBrowserName(), nameMax: DOT_NAME_MAX,   // 방에서 부를 이름(설정 화면이 입력칸에 채운다)
        need: st === 'ready' ? null : 'login',
        why: st === 'ready' ? null : st === 'cloudflare' ? 'Cloudflare 확인이 필요합니다. 서버에서 login으로 한 번 열어 주세요.' : '크로미움 프로필에 로그인이 없습니다. 서버에서 login 또는 import-session으로 넣어 주세요.' }
    }
    if (k === GEMINI) return { label: SERVICES[k].label, connected: installed(k), running: running(k), ready: gk, need: gk ? null : 'key', why: gk ? null : 'Gemini API 키를 넣어 주세요(Google AI Studio에서 발급).' }
    return { label: SERVICES[k].label, connected: k === 'pickle' ? pickles.some((p) => p.installed || p.connected) : installed(k), running: k === 'pickle' ? pickles.some((p) => p.running) : running(k),
      ready: k === 'pickle' ? pkOn : k === 'dots' ? dotsReady() : a.ok, need: k === 'dots' ? (dotsReady() ? null : 'token') : k === 'pickle' ? (nodeOk() ? (pkOn ? null : 'login') : 'node') : (a.ok ? null : a.need), why: k === 'dots' ? null : k === 'pickle' ? (nodeOk() ? null : `Node 22.18 이상 필요(지금 ${process.versions.node})`) : (a.ok ? null : a.why) }
  }
  return {
    server: { up: !!h, autostart: installed('server'), dir: DIR, version: h?.version || null },
    pickles,
    gemini: { keySet: gk, keyHint: gk ? maskKey(readKey(HOME)) : null, model: readModel(HOME), models: readModels(HOME), connected: installed(GEMINI), running: running(GEMINI) },   // 키 원문은 내보내지 않는다(끝 4자만)
    agents: Object.fromEntries(['pickle', 'muse', 'aside', 'dots', 'dotbrowser', GEMINI].map((k) => [k, row(k)])),
    tools: Object.fromEntries(Object.keys(TOOLS).map((k) => [k, { label: TOOLS[k].label, ...toolState(k) }])),
    node: process.versions.node, platform: process.platform, config: path.join(HOME, 'config.json'),
  }
}
export function uninstall() { for (const k of [...Object.keys(SERVICES), ...readPickles(HOME).map((p) => pickleKey(p.id))]) remove(k); return `자동 실행을 모두 뺐습니다. 대화 기록과 설정은 ${HOME}에 남아 있습니다.` }

// ---- 터미널 ----
// 설치(aigit setup) 끝에 한 번만: GitHub 별을 눌러 줄지 묻는다. 「y」일 때만 누른다(12-02)
async function askStar() {
  const St = await import('./star.mjs'); if (St.asked() || !process.stdin.isTTY) return
  const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout })
  const a = (await rl.question(`\n에이지트가 마음에 드시면 GitHub에서 별(★)을 눌러 주실래요? 내 GitHub 계정으로 ${St.URL} 에 별을 누릅니다. [y/N] `)).trim().toLowerCase(); rl.close()
  const r = await St.answer(a === 'y' || a === 'yes' || a === 'ㅛ')
  console.log(r.starred ? '별을 눌렀습니다. 고맙습니다!' : r.url ? `GitHub CLI(gh)로 누르지 못했습니다. 여기서 직접 눌러 주세요: ${r.url}` : '알겠습니다. 다시 묻지 않습니다.')
}
export async function run(a) {
  const [c, k] = a, say = (t) => t && console.log(t)
  try {
    if (c === 'setup') { say(await setup()); return askStar() }
    if (c === 'connect') return say(await connect(k, { interactive: true }))
    if (c === 'disconnect') return say(disconnect(k))
    if (c === 'uninstall') return say(uninstall())
    if (c === 'status') {
      const s = await statusData()
      say(`대화방 서버: ${s.server.up ? '켜짐' : '꺼짐'}${s.server.autostart ? ' · 자동 실행 등록됨' : ''} · 프로그램 위치 ${s.server.dir}`)
      for (const x of Object.values(s.agents)) say(`${x.label}: ${x.connected ? '연결됨' : '연결 안 됨'} · ${x.running ? '돌고 있음' : '멈춤'}${x.why ? ' · ' + x.why : x.need === 'login' ? ' · 로그인 필요' : ''}`)
      for (const p of s.pickles || []) say(`  피클 ${p.name} (${p.id}): ${p.connected ? '로그인됨' : '로그인 안 됨'} · ${p.running ? '돌고 있음' : '멈춤'}${p.installed ? '' : ' · 자동 실행 없음'}`)
      for (const x of Object.values(s.tools)) say(`${x.label}: ${x.connected ? '연결됨' : x.found ? '연결 안 됨' : '설치 안 됨'}`)
      return say(`Node ${s.node} · 설정 ${s.config}`)
    }
  } catch (e) { console.error('에이지트:', e.message); process.exit(1) }
}
