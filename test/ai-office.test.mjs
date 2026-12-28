// AI 오피스(12-22): 7명 로스터·프로젝트 파이프라인 상태·지시 명령(방에 @금콩 글)·단계/작업자/수정 루프/멤버 상태 갱신·방 활동 추론·인증과 화면 라우트
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'
import { spawn } from 'node:child_process'
import * as OFF from '../ai-office.mjs'
import * as R from '../room.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-ai-office-'))
const nap = (ms) => new Promise((k) => setTimeout(k, ms))
const roomWith = (id = 'abcd1234') => {
  const r = R.newChat({ who: [
    { name: '금콩 - 팀장', machine: 'local' }, { name: '제미나이 - 조사', machine: 'local' }, { name: '태콩 - 검토', machine: 'local' },
    { name: '귤콩 - 개발', machine: 'local' }, { name: '콩 - 지원', machine: 'local' }, { name: '쿵 - 지원', machine: 'local' }, { name: 'GPT - 작업자', machine: 'local' },
  ] })
  r.id = id
  r.people.forEach((p) => { p.state = 'joined' })
  return r
}

test('로스터: 7명(GPT·제미나이·금콩·태콩·귤콩·콩·쿵)과 이름 맞추기', () => {
  assert.deepEqual(OFF.MEMBERS.map((m) => m.name), ['GPT', '제미나이', '금콩', '태콩', '귤콩', '콩', '쿵'])
  assert.equal(OFF.MEMBERS.length, 7)
  for (const [input, id] of [['GPT', 'gpt'], ['gpt', 'gpt'], ['챗GPT', 'gpt'], ['Codex', 'gpt'], ['제미나이', 'gemini'], ['제미나이 - 조사', 'gemini'], ['Gemini', 'gemini'], ['금콩', 'geumkong'], ['금콩 - 팀장', 'geumkong'], ['태콩', 'taekong'], ['귤콩', 'gyulkong'], ['콩', 'kong'], ['콩 - 지원', 'kong'], ['쿵', 'kung'], ['쿵(지원)', 'kung']]) {
    assert.equal(OFF.resolveMember(input)?.id, id, input)
  }
  assert.equal(OFF.resolveMember('금콩'), OFF.MEMBER_BY_ID.geumkong)
  assert.equal(OFF.resolveMember('콩나물'), null)
  assert.equal(OFF.resolveMember('없는사람'), null)
  assert.equal(OFF.resolveMember(''), null)
})

test('빈 상태: 프로젝트 없음, 7명 모두 자동 퇴근(활동 기록 없음 → idle_8h), 파이프라인 null', () => {
  const v = OFF.buildOfficeView(OFF.emptyState('abcd1234'), { id: 'abcd1234', topic: '방', people: [], messages: [] }, { now: 1000 })
  assert.equal(v.projects.length, 0)
  assert.equal(v.pipeline, null)
  assert.equal(v.members.length, 7)
  assert.ok(v.members.every((m) => m.status === 'off_work' && m.source === 'default' && m.scene === 'away' && m.reason === 'idle_8h' && m.lastActiveAt === null))
  assert.equal(v.room.people, 0)
  assert.equal(v.room.tier, 't1')
})

test('방 크기 단계(12-22, 4단계): 회사원 활성 인원 3~4명 t1 · 5~6명 t2 · 7~8명 t3 · 9~10명+ t4 (나간 사람은 빼고 센다)', () => {
  assert.equal(OFF.officeTier(0), 't1')
  assert.equal(OFF.officeTier(3), 't1')
  assert.equal(OFF.officeTier(4), 't1')
  assert.equal(OFF.officeTier(5), 't2')
  assert.equal(OFF.officeTier(6), 't2')
  assert.equal(OFF.officeTier(7), 't3')
  assert.equal(OFF.officeTier(8), 't3')
  assert.equal(OFF.officeTier(9), 't4')
  assert.equal(OFF.officeTier(10), 't4')
  assert.equal(OFF.officeTier(12), 't4')
  assert.deepEqual(OFF.OFFICE_TIER_ALIASES, { small: 't1', medium: 't3', large: 't4' })
  const people = Array.from({ length: 10 }, (_, i) => ({ id: 'p' + i, name: '사람' + i, state: i < 3 ? 'left' : 'joined' }))
  const v = OFF.buildOfficeView(OFF.emptyState('abcd1234'), { id: 'abcd1234', topic: '방', people, messages: [] }, { now: 1000 })
  assert.equal(v.room.people, 7)      // 나간 3명은 세지 않는다
  assert.equal(v.room.tier, 't3')
})

test('지시 명령: 새 프로젝트(지시 완료·금콩 팀장 진행 중·작업자 대기)와 제목 갱신', () => {
  const st = OFF.emptyState('abcd1234')
  const out = OFF.applyCommand(st, { text: '신제품 소개 페이지 만들기', projectTitle: '신제품 소개' }, { now: 100 })
  assert.equal(out.created, true)
  const p = out.project
  assert.equal(p.title, '신제품 소개')
  assert.equal(p.stages.instruction.status, 'done')
  assert.equal(p.stages.instruction.detail, '신제품 소개 페이지 만들기')
  assert.equal(p.stages.leader.owner, '금콩')
  assert.equal(p.stages.leader.status, 'in_progress')
  assert.deepEqual(p.stages.workers.map((w) => w.member), ['gemini', 'gpt', 'gyulkong'])
  assert.ok(p.stages.workers.every((w) => w.status === 'pending' && w.substeps.design === 'pending' && w.substeps.build === 'pending' && w.substeps.test === 'pending'))
  assert.equal(p.stages.review.owner, '태콩')
  assert.equal(p.stages.review.status, 'pending')
  assert.equal(p.stages.final.status, 'pending')
  assert.equal(p.revision.active, false)
  assert.equal(st.activeProjectId, p.id)

  // 같은 제목 → 같은 프로젝트를 새 지시로 다시 시작
  const again = OFF.applyCommand(st, { text: '색깔을 더 밝게 바꿔 주세요', projectTitle: '신제품 소개' }, { now: 200 })
  assert.equal(again.created, false)
  assert.equal(again.project.id, p.id)
  assert.equal(st.projects.length, 1)
  assert.equal(again.project.stages.instruction.detail, '색깔을 더 밝게 바꿔 주세요')
  assert.equal(again.project.stages.leader.status, 'in_progress')

  // 다른 지시 → 새 프로젝트가 맨 위·활성
  const second = OFF.applyCommand(st, { text: '시장 조사도 해 줘' }, { now: 300 })
  assert.equal(second.created, true)
  assert.equal(st.projects.length, 2)
  assert.equal(st.projects[0].id, second.project.id)
  assert.equal(st.activeProjectId, second.project.id)
  assert.equal(second.project.title.length > 0, true)
  const v = OFF.buildOfficeView(st, { id: 'abcd1234', people: [], messages: [] }, { now: 400 })
  assert.equal(v.projects[0].active, true)
  assert.equal(v.pipeline.id, second.project.id)
  assert.throws(() => OFF.applyCommand(st, { text: '   ' }), /지시/)
})

test('단계·작업자·하위 단계·수정 루프·최종본 갱신', () => {
  const st = OFF.emptyState('abcd1234')
  OFF.applyCommand(st, { text: '신제품 소개 페이지 만들기', projectTitle: '신제품 소개' }, { now: 100 })
  OFF.applyUpdate(st, { stage: 'leader', status: 'done', detail: '역할 나눔 완료' }, { now: 200 })
  let p = st.projects[0]
  assert.equal(p.stages.leader.status, 'done')
  assert.equal(p.stages.leader.detail, '역할 나눔 완료')

  OFF.applyUpdate(st, { worker: '제미나이', status: 'done', task: '경쟁 제품 5개 비교', speech: '조사 끝!' }, { now: 210 })
  OFF.applyUpdate(st, { worker: 'gyulkong', status: 'working', role: '개발', task: '첫 화면 만들기', substeps: { design: 'done', build: 'in_progress', test: 'pending' } }, { now: 220 })
  OFF.applyUpdate(st, { worker: 'gyulkong', substep: 'test', substepStatus: 'done' }, { now: 230 })
  p = st.projects[0]
  const gm = p.stages.workers.find((w) => w.member === 'gemini')
  assert.equal(gm.status, 'done'); assert.equal(gm.speech, '조사 끝!')
  const gy = p.stages.workers.find((w) => w.member === 'gyulkong')
  assert.equal(gy.status, 'in_progress')
  assert.deepEqual(gy.substeps, { design: 'done', build: 'in_progress', test: 'done' })

  // 새 작업자 추가(콩·쿵) + 한글 단계 이름
  OFF.applyUpdate(st, { worker: { member: '콩', role: '지원', task: '검수', status: 'pending' } }, { now: 240 })
  OFF.applyUpdate(st, { worker: '쿵', status: 'in_progress', task: '정리', substeps: { 설계: '완료', 제작: '진행 중', 시험: '대기' } }, { now: 241 })
  p = st.projects[0]
  assert.equal(p.stages.workers.length, 5)
  assert.equal(p.stages.workers.find((w) => w.member === 'kung').substeps.build, 'in_progress')
  assert.equal(p.stages.workers.find((w) => w.member === 'kong').status, 'pending')

  // 검토 → 수정 루프
  OFF.applyUpdate(st, { stage: 'review', status: 'revision', worker: 'gyulkong', note: '수정' }, { now: 300 })
  p = st.projects[0]
  assert.equal(p.stages.review.status, 'revision')
  assert.equal(p.revision.active, true)
  assert.equal(p.revision.to, 'gyulkong')
  assert.equal(p.revision.count, 1)
  assert.equal(p.stages.workers.find((w) => w.member === 'gyulkong').status, 'revision')

  // 수정 맡은 작업자가 완료를 보고하면 루프가 닫히고 검토로 돌아간다
  OFF.applyUpdate(st, { worker: 'gyulkong', status: 'done' }, { now: 350 })
  p = st.projects[0]
  assert.equal(p.revision.active, false)
  assert.equal(p.stages.review.status, 'in_progress')
  assert.equal(p.stages.workers.find((w) => w.member === 'gyulkong').status, 'done')

  // 다른 작업자로 수정 루프 수동 지정/해제
  OFF.applyUpdate(st, { action: 'revise', worker: 'gpt', note: '그림 고치기' }, { now: 360 })
  p = st.projects[0]
  assert.equal(p.revision.active, true); assert.equal(p.revision.to, 'gpt'); assert.equal(p.revision.count, 2)
  assert.equal(p.stages.workers.find((w) => w.member === 'gpt').status, 'revision')
  OFF.applyUpdate(st, { revision: { active: false } }, { now: 370 })
  p = st.projects[0]
  assert.equal(p.revision.active, false); assert.equal(p.stages.review.status, 'in_progress')
  assert.equal(p.stages.workers.find((w) => w.member === 'gpt').status, 'in_progress')

  // 최종본 완료 → 프로젝트 완료
  OFF.applyUpdate(st, { stage: 'final', status: 'done', detail: '완성' }, { now: 400 })
  p = st.projects[0]
  assert.equal(OFF.statusOfProject(p), 'done')

  // 멤버 명시 상태와 해제
  OFF.applyUpdate(st, { member: '태콩', status: 'delivering', speech: '검토 결과 정리했어요', task: '검토 보고' }, { now: 410 })
  assert.deepEqual(st.members.taekong, { status: 'delivering', speech: '검토 결과 정리했어요', task: '검토 보고', at: 410 })
  OFF.applyUpdate(st, { member: '태콩', status: 'auto' }, { now: 420 })
  assert.equal(st.members.taekong, undefined)

  // 회의(meeting)·퇴근(off_work)·수면(sleep) 상태와 한글 별칭
  OFF.applyUpdate(st, { member: '금콩', status: 'meeting', speech: '여기 확인!' }, { now: 430 })
  assert.equal(st.members.geumkong.status, 'meeting')
  OFF.applyUpdate(st, { member: '쿵', status: '퇴근' }, { now: 431 })
  assert.equal(st.members.kung.status, 'off_work')
  OFF.applyUpdate(st, { member: '콩', status: 'sleep' }, { now: 432 })
  assert.equal(st.members.kong.status, 'resting')
  const v2 = OFF.buildOfficeView(st, { id: 'abcd1234', people: [], messages: [] }, { now: 440 })
  assert.equal(v2.members.find((m) => m.id === 'geumkong').scene, 'meeting')
  assert.equal(v2.members.find((m) => m.id === 'kung').scene, 'away')
  assert.equal(OFF.MEMBER_STATUS_LABELS.meeting, '회의 중')
  assert.equal(OFF.MEMBER_STATUS_LABELS.off_work, '퇴근')
  OFF.applyUpdate(st, { member: '금콩', status: 'auto' }, { now: 450 })
  OFF.applyUpdate(st, { member: '쿵', status: 'auto' }, { now: 451 })
  OFF.applyUpdate(st, { member: '콩', status: 'auto' }, { now: 452 })

  // 잘못된 값은 거절
  assert.throws(() => OFF.applyUpdate(st, { member: '없는사람', status: 'working' }), /모르는 멤버/)
  assert.throws(() => OFF.applyUpdate(st, { member: '태콩', status: 'nope' }), /멤버 상태/)
  assert.throws(() => OFF.applyUpdate(st, { worker: 'gyulkong', status: 'nope' }), /작업 상태/)
  assert.throws(() => OFF.applyUpdate(st, { stage: 'review', status: 'nope' }), /단계 상태/)
  assert.throws(() => OFF.applyUpdate(st, { stage: 'nope', status: 'done' }), /단계는/)
})

test('방 활동으로 멤버 상태 추론: 프로젝트 단계·작성 중·최근 결과 전달·명시 상태 우선', () => {
  const st = OFF.emptyState('abcd1234')
  OFF.applyCommand(st, { text: '신제품 소개 페이지 만들기', projectTitle: '신제품 소개' }, { now: 1000 })
  const room = { id: 'abcd1234', people: [], messages: [], active: {} }
  let v = OFF.buildOfficeView(st, room, { now: 1000 })
  const by = (id) => v.members.find((m) => m.id === id)
  assert.equal(by('geumkong').status, 'presenting')   // 금콩 팀장 분배 진행 중 → 칠판
  assert.equal(by('gemini').status, 'waiting')
  assert.equal(by('gpt').status, 'waiting')
  assert.equal(by('gyulkong').status, 'waiting')
  assert.equal(by('taekong').status, 'waiting')       // 검토 대기 → 의자
  assert.equal(by('kong').status, 'off_work')        // 활동 기록이 없는 직원은 자동 퇴근(idle_8h)
  assert.equal(by('kong').reason, 'idle_8h')
  assert.equal(by('kung').status, 'off_work')
  assert.equal(by('kong').scene, 'away')

  OFF.applyUpdate(st, { worker: 'gyulkong', status: 'in_progress', task: '첫 화면 만들기' }, { now: 1100 })
  OFF.applyUpdate(st, { stage: 'leader', status: 'done' }, { now: 1100 })
  v = OFF.buildOfficeView(st, room, { now: 1150 })
  assert.equal(by('gyulkong').status, 'working')
  assert.equal(by('gyulkong').task, '첫 화면 만들기')

  // 방 참가자가 지금 답하는 중 → working, 최근 글 → delivering + 말풍선
  const room2 = {
    id: 'abcd1234',
    people: [{ id: 'a1', name: '금콩 - 팀장', state: 'joined' }, { id: 'a2', name: '제미나이 - 조사', state: 'joined' }],
    active: { a1: 5000 },
    messages: [{ n: 1, from: '제미나이 - 조사', by: 'a2', text: '**경쟁 제품 5개 비교** 끝냈어요!', kind: 'talk', at: 3000 }],
  }
  v = OFF.buildOfficeView(st, room2, { now: 6000 })
  assert.equal(by('geumkong').status, 'working')
  assert.equal(by('gemini').status, 'delivering')
  assert.match(by('gemini').speech, /경쟁 제품 5개 비교/)
  assert.equal(by('gemini').source, 'inferred')
  // 오래된 글은 전달로 보지 않는다
  v = OFF.buildOfficeView(st, room2, { now: 200000 })
  assert.notEqual(by('gemini').status, 'delivering')

  // 명시 상태가 있으면 추론보다 우선
  OFF.applyUpdate(st, { member: '태콩', status: 'delivering', speech: '검토 끝', task: '검토' }, { now: 5000 })
  v = OFF.buildOfficeView(st, room2, { now: 6000 })
  assert.equal(by('taekong').status, 'delivering')
  assert.equal(by('taekong').speech, '검토 끝')
  assert.equal(by('taekong').source, 'explicit')
})

test('자동 퇴근(8시간 미활동): 쉬는·대기 직원은 마지막 활동 8시간 뒤 off_work(idle_8h), 활동 중·사장 태경은 제외', () => {
  const H = 60 * 60 * 1000, now = 1000 * H
  assert.equal(OFF.AUTO_OFFWORK_MS, 8 * H)
  assert.equal(OFF.AUTO_OFFWORK_REASON, 'idle_8h')
  // 판정: 딱 8시간부터 퇴근 · 활동 중 4상태는 제외 · 사장 태경은 상주라 제외 · 활동 기록 없음은 제외
  assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.gyulkong, 'resting', now - 8 * H, now), 'idle_8h')
  assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.gyulkong, 'resting', now - 8 * H + 1, now), null)
  assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.gyulkong, 'waiting', now - 8 * H, now), 'idle_8h')
  // 활동 기록 없음(null·0·undefined)도 '한 번도 시작 안 한 오래 쉬는 직원' → 자동 퇴근(12-23 수정: 예전엔 영원히 휴식 ZZZ)
  assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.gyulkong, 'resting', null, now), 'idle_8h')
  assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.gyulkong, 'resting', 0, now), 'idle_8h')
  assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.gyulkong, 'resting', undefined, now), 'idle_8h')
  assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.kong, 'resting', null, now), 'idle_8h')
  assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.kung, 'resting', null, now), 'idle_8h')
  assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.gyulkong, 'working', null, now), null)      // 활동 중 상태는 기록이 없어도 출근 유지
  assert.equal(OFF.autoOffworkReason({ id: 'taekyeong', name: '태경' }, 'resting', null, now), null)   // 사장은 기록이 없어도 상주
  for (const s of ['working', 'meeting', 'presenting', 'delivering']) assert.equal(OFF.autoOffworkReason(OFF.MEMBER_BY_ID.gyulkong, s, now - 20 * H, now), null, s)
  assert.equal(OFF.isBossMember({ id: 'taekyeong', name: '태경' }), true)
  assert.equal(OFF.isBossMember({ name: '태경 - 사장' }), true)
  assert.equal(OFF.isBossMember(OFF.MEMBER_BY_ID.geumkong), false)
  assert.equal(OFF.autoOffworkReason({ id: 'taekyeong', name: '태경' }, 'resting', now - 20 * H, now), null)

  // 활동 기록이 없는 빈 상태 — 모두 자동 퇴근(idle_8h), 사장 태경만 상주(모델에는 멤버 7명만 있고 사장은 화면 고정)
  const empty = OFF.buildOfficeView(OFF.emptyState('abcd1234'), { id: 'abcd1234', people: [], messages: [] }, { now })
  assert.ok(empty.members.every((m) => m.status === 'off_work' && m.source === 'default' && m.lastActiveAt === null && m.reason === 'idle_8h'))

  // 명시 상태: 마지막 활동(명시 상태 시각)이 8시간 이상 전인 resting·waiting만 자동 퇴근
  const st = OFF.emptyState('abcd1234')
  OFF.applyUpdate(st, { member: '귤콩', status: 'resting', speech: '잠깐 쉼' }, { now: now - 8 * H })
  OFF.applyUpdate(st, { member: '콩', status: 'waiting' }, { now: now - 8 * H + 1 })
  OFF.applyUpdate(st, { member: '금콩', status: 'working', task: '개발' }, { now: now - 20 * H })
  const v = OFF.buildOfficeView(st, { id: 'abcd1234', people: [], messages: [] }, { now })
  const by = (id) => v.members.find((m) => m.id === id)
  assert.equal(by('gyulkong').status, 'off_work')
  assert.equal(by('gyulkong').scene, 'away')
  assert.equal(by('gyulkong').reason, 'idle_8h')
  assert.equal(by('gyulkong').lastActiveAt, now - 8 * H)
  assert.equal(by('kong').status, 'waiting')
  assert.equal(by('kong').reason, undefined)
  assert.equal(by('geumkong').status, 'working')     // 활동 중(working)은 오래돼도 그대로
  assert.equal(by('geumkong').reason, undefined)
})

test('자동 퇴근 활동 시각: 최근 메시지·답하는 중·작업 시각이 8시간 안이면 유지, 호출·작업 시작이면 즉시 working으로 출근', () => {
  const H = 60 * 60 * 1000, T = 1000 * H, now = T + 10 * H
  const room = {
    id: 'abcd1234',
    people: [
      { id: 'a1', name: '금콩 - 팀장', state: 'joined' },
      { id: 'a2', name: '제미나이 - 조사', state: 'joined' },
      { id: 'a3', name: '태콩 - 검토', state: 'joined' },
    ],
    active: {},
    messages: [
      { n: 1, from: '제미나이 - 조사', by: 'a2', text: '조사 끝', kind: 'talk', at: T + 1 * H },   // 9시간 전 → 퇴근
      { n: 2, from: '태콩 - 검토', by: 'a3', text: '검토 중', kind: 'talk', at: T + 3 * H },      // 7시간 전 → 아직 휴식
    ],
  }
  const st = OFF.emptyState('abcd1234')
  OFF.applyUpdate(st, { member: '금콩', status: 'resting' }, { now: T + 1 * H })   // 명시 resting도 9시간 전
  let v = OFF.buildOfficeView(st, room, { now })
  const by = (id) => v.members.find((m) => m.id === id)
  assert.equal(by('gemini').status, 'off_work'); assert.equal(by('gemini').reason, 'idle_8h'); assert.equal(by('gemini').lastActiveAt, T + 1 * H)
  assert.equal(by('taekong').status, 'resting'); assert.equal(by('taekong').reason, undefined); assert.equal(by('taekong').lastActiveAt, T + 3 * H)
  assert.equal(by('geumkong').status, 'off_work'); assert.equal(by('geumkong').reason, 'idle_8h')
  assert.equal(by('kung').status, 'off_work'); assert.equal(by('kung').reason, 'idle_8h')   // 활동 기록 없음 → 자동 퇴근

  // 다시 호출(답하는 중 active)되면 낡은 명시 resting 대신 즉시 working(출근)
  room.active = { a1: now - 60000 }
  v = OFF.buildOfficeView(st, room, { now })
  assert.equal(by('geumkong').status, 'working')
  assert.equal(by('geumkong').reason, undefined)
  assert.equal(by('geumkong').lastActiveAt, now - 60000)

  // 작업 시작(project worker 갱신)도 즉시 출근 — 10시간 전 대기 작업자는 퇴근, 시작된 작업자는 working
  const st2 = OFF.emptyState('abcd1234')
  OFF.applyCommand(st2, { text: '신제품 소개 페이지', projectTitle: '신제품 소개' }, { now: T })
  v = OFF.buildOfficeView(st2, { id: 'abcd1234', people: [], messages: [] }, { now })
  const by2 = (id) => v.members.find((m) => m.id === id)
  assert.equal(by2('gemini').status, 'off_work'); assert.equal(by2('gemini').reason, 'idle_8h')   // 분배 대기 10시간 경과
  assert.equal(by2('gpt').status, 'off_work')
  assert.equal(by2('geumkong').status, 'presenting'); assert.equal(by2('geumkong').reason, undefined)   // 팀장은 활동 중
  assert.equal(by2('taekong').status, 'off_work')       // 검토 대기 10시간 경과
  OFF.applyUpdate(st2, { worker: 'gemini', status: 'in_progress', task: '시장 조사' }, { now: now - 1000 })
  v = OFF.buildOfficeView(st2, { id: 'abcd1234', people: [], messages: [] }, { now })
  assert.equal(by2('gemini').status, 'working')
  assert.equal(by2('gemini').reason, undefined)
  assert.equal(by2('gemini').lastActiveAt, now - 1000)
  assert.equal(by2('gpt').status, 'off_work')

  // 답하는 중(active) 시각도 활동 시각 — 9시간 전이면 퇴근
  const room3 = { id: 'abcd1234', people: [{ id: 'a1', name: '금콩 - 팀장', state: 'joined' }], active: { a1: now - 9 * H }, messages: [] }
  const v3 = OFF.buildOfficeView(OFF.emptyState('abcd1234'), room3, { now })
  assert.equal(v3.members.find((m) => m.id === 'geumkong').status, 'off_work')
  assert.equal(v3.members.find((m) => m.id === 'geumkong').reason, 'idle_8h')
})

test('방별 상태 파일: HOME/office/<room>.json(0600) 저장·읽기·삭제', () => {
  const home = tmp()
  const st = OFF.emptyState('abcd1234')
  OFF.applyCommand(st, { text: '지시' }, { now: 100 })
  const file = OFF.saveState(home, 'abcd1234', st)
  assert.equal(file, path.join(home, 'office', 'abcd1234.json'))
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const back = OFF.loadState(home, 'abcd1234')
  assert.equal(back.projects.length, 1)
  assert.equal(back.projects[0].instruction, '지시')
  assert.deepEqual(OFF.loadState(home, 'deadbeef'), OFF.emptyState('deadbeef'))
  OFF.removeState(home, 'abcd1234')
  assert.equal(fs.existsSync(file), false)
  assert.throws(() => OFF.officeFile(home, '../x'), /방 id/)
})

test('HTTP: 오피스 조회·지시 명령·상태 갱신·방 글/권한·화면 라우트', { timeout: 60000 }, async () => {
  const D = path.resolve(import.meta.dirname, '..'), home = tmp(), PORT = 48978, B = `http://127.0.0.1:${PORT}`
  fs.mkdirSync(path.join(home, 'rooms'), { recursive: true })
  const room = roomWith('abcd1234')
  fs.writeFileSync(path.join(home, 'rooms', 'abcd1234.json'), JSON.stringify(room))
  const bin = path.join(home, 'bin'); fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'python3'), '#!/bin/sh\ncat >/dev/null; echo "[]"\n', { mode: 0o755 })
  const child = spawn(process.execPath, [path.join(D, 'server.mjs')], {
    env: { ...process.env, PATH: bin + ':' + process.env.PATH, AGENTTALK_HOME: home, AGENTTALK_PORT: String(PORT), AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python' },
    stdio: 'ignore',
  })
  const raw = (p, { method = 'GET', headers = {}, body = null } = {}) => new Promise((ok, bad) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, (s) => {
      let b = ''; s.setEncoding('utf8'); s.on('data', (d) => (b += d)); s.on('end', () => ok({ status: s.statusCode, headers: s.headers, body: b }))
    })
    r.on('error', bad); if (body != null) r.write(body); r.end()
  })
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`${B}/api/hello`); break } catch { await nap(100) } }
    const tok = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim()
    assert.match(tok, /^[0-9a-f]{48}$/)
    const api = async (p, body, t = tok) => {
      const r = await fetch(`${B}/api/${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-agenttalk': t, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { s: r.status, j: await r.json() }
    }
    const part = room.people.find((p) => p.name.startsWith('제미나이')).token

    // 인증 없음 → 403/401, 모르는 방 → 404
    assert.equal((await api('rooms/abcd1234/office', undefined, '')).s, 403)
    assert.equal((await api('rooms/deadbeef/office')).s, 404)

    // 빈 오피스
    let r = await api('rooms/abcd1234/office')
    assert.equal(r.s, 200)
    assert.equal(r.j.ok, true)
    assert.equal(r.j.roster.length, 7)
    assert.equal(r.j.members.length, 7)
    assert.equal(r.j.projects.length, 0)
    assert.equal(r.j.pipeline, null)

    // 지시 명령(방 주인만) → 프로젝트 + 방에 @금콩 글 + 금콩 깨우기
    assert.equal((await api('rooms/abcd1234/office/command', { text: '신제품 소개 페이지 만들기', projectTitle: '신제품 소개' }, part)).s, 403)
    assert.equal((await api('rooms/abcd1234/office/command', { text: '   ' })).s, 400)
    r = await api('rooms/abcd1234/office/command', { text: '신제품 소개 페이지 만들기', projectTitle: '신제품 소개' })
    assert.equal(r.s, 200)
    assert.equal(r.j.created, true)
    assert.equal(r.j.projectId.length > 0, true)
    assert.equal(r.j.message.text, '@금콩 신제품 소개 페이지 만들기')
    assert.equal(r.j.office.pipeline.stages.instruction.status, 'done')
    assert.equal(r.j.office.pipeline.stages.leader.status, 'in_progress')
    const roomNow = (await api('rooms/abcd1234')).j
    const last = roomNow.messages.at(-1)
    assert.equal(last.kind, 'owner')
    assert.equal(last.text, '@금콩 신제품 소개 페이지 만들기')
    const goldId = room.people.find((p) => p.name.startsWith('금콩')).id
    assert.ok(roomNow.active && roomNow.active[goldId], '금콩이 답하는 중으로 깨어나야 한다')

    // 이미 @금콩이 들어 있으면 두 번 붙이지 않는다
    r = await api('rooms/abcd1234/office/command', { text: '@금콩 시장 조사도 해 줘', projectTitle: '시장 조사' })
    assert.equal(r.j.message.text, '@금콩 시장 조사도 해 줘')
    assert.equal(r.j.office.projects.length, 2)

    // 상태 파일이 방 폴더에 생겼다(0600)
    const sf = path.join(home, 'office', 'abcd1234.json')
    assert.equal(fs.existsSync(sf), true)
    assert.equal(fs.statSync(sf).mode & 0o777, 0o600)

    // 참가자 토큰으로 작업자 상태 보고 가능
    r = await api('rooms/abcd1234/office/state', { worker: 'gyulkong', status: 'in_progress', task: '첫 화면 만들기', substeps: { design: 'done', build: 'in_progress', test: 'pending' } }, part)
    assert.equal(r.s, 200)
    let gy = r.j.office.pipeline.stages.workers.find((w) => w.member === 'gyulkong')
    assert.equal(gy.status, 'in_progress')
    assert.deepEqual(gy.substeps, { design: 'done', build: 'in_progress', test: 'pending' })
    let mem = r.j.office.members.find((m) => m.id === 'gyulkong')
    assert.equal(mem.status, 'working')

    // 검토 → 수정 루프 → 작업자 완료 → 검토 재개 → 최종본
    r = await api('rooms/abcd1234/office/state', { stage: 'review', status: 'revision', worker: 'gyulkong', note: '수정' })
    assert.equal(r.j.office.pipeline.revision.active, true)
    assert.equal(r.j.office.pipeline.revision.to, 'gyulkong')
    assert.equal(r.j.office.pipeline.stages.review.status, 'revision')
    r = await api('rooms/abcd1234/office/state', { worker: 'gyulkong', status: 'done' })
    assert.equal(r.j.office.pipeline.revision.active, false)
    assert.equal(r.j.office.pipeline.stages.review.status, 'in_progress')
    r = await api('rooms/abcd1234/office/state', { stage: 'final', status: 'done', detail: '완성' })
    assert.equal(r.j.office.pipeline.status, 'done')

    // 멤버 명시 상태 + 해제, 잘못된 값 400
    r = await api('rooms/abcd1234/office/state', { member: '태콩', status: 'delivering', speech: '검토 끝났어요', task: '검토 보고' })
    let tk = r.j.office.members.find((m) => m.id === 'taekong')
    assert.equal(tk.status, 'delivering'); assert.equal(tk.speech, '검토 끝났어요'); assert.equal(tk.source, 'explicit')
    r = await api('rooms/abcd1234/office/state', { member: '태콩', status: 'auto' })
    assert.notEqual(r.j.office.members.find((m) => m.id === 'taekong').source, 'explicit')
    assert.equal((await api('rooms/abcd1234/office/state', { member: '없는사람', status: 'resting' })).s, 400)
    assert.equal((await api('rooms/abcd1234/office/state', { worker: 'gyulkong', status: 'nope' })).s, 400)

    // ?project= 로 다른 프로젝트 파이프라인 조회
    const all = (await api('rooms/abcd1234/office')).j
    const other = all.projects.find((p) => p.title === '신제품 소개')
    r = await api('rooms/abcd1234/office?project=' + other.id)
    assert.equal(r.j.pipeline.title, '신제품 소개')
    assert.equal(r.j.pipeline.status, 'active')

    // 화면 라우트: / 는 AI 오피스 링크, /office 는 오피스 화면
    const root = await raw('/')
    assert.equal(root.status, 200)
    assert.match(root.body, /\/office/)
    const officePage = await raw('/office')
    assert.equal(officePage.status, 200)
    assert.match(officePage.body, /AI 오피스/)
    assert.match(officePage.body, /실시간 파이프라인/)
    assert.match(officePage.body, /quotaList/)          // 사이드바 남은 한도 게이지(peers?v=2) 유지
    assert.match(officePage.body, /embed/)               // 방 카드 임베드 모드(?embed=1) 지원
    assert.match(officePage.headers['content-security-policy'] || '', /default-src 'none'/)

    // 오피스 그림(4단계 배경·캐릭터·효과)은 /assets/office/*.png 로만 공개하고 경로를 벗어나면 404
    for (const name of ['office-bg.png', 'office-bg-small.png', 'office-bg-mid.png', 'office-bg-large.png', 'char-geumkong.png', 'char-geumkong-sit.png', 'char-taekyeong-sit.png', 'char-muse.png', 'char-aside.png', 'char-orca.png', 'fx-bulb.png', 'fx-spark.png',
      'mod-room-shell.png', 'mod-sky-bg.png', 'mod-desk-back.png', 'mod-desk-front.png', 'mod-desk-boss.png', 'mod-chair-back.png', 'mod-table.png', 'mod-prop-sofa-nw.png', 'mod-char-geumkong.png', 'mod-char-taekyeong.png', 'mod-fx-flame.png']) {
      const img = await raw('/assets/office/' + name)
      assert.equal(img.status, 200, name)
      assert.match(img.headers['content-type'] || '', /image\/png/, name)
    }
    assert.equal((await raw('/assets/office/../owner.token')).status, 404)
    assert.equal((await raw('/assets/office/nope.png')).status, 404)

    // 공개 호스트: 미인증 /office 는 로그인으로, ?k= 열쇠는 쿠키로 바꿔 /office 로 보낸다
    const pub = await raw('/office', { headers: { host: 'office.example.com' } })
    assert.equal(pub.status, 303); assert.equal(pub.headers.location, '/login')
    const pubk = await raw('/office?k=' + tok, { headers: { host: 'office.example.com' } })
    assert.equal(pubk.status, 303); assert.equal(pubk.headers.location, '/office')
    const ck = String(pubk.headers['set-cookie'] || '').split(';')[0]
    assert.ok(ck.length > 0)
    const pubOk = await raw('/office', { headers: { host: 'office.example.com', cookie: ck } })
    assert.equal(pubOk.status, 200); assert.match(pubOk.body, /AI 오피스/)
    const pubApi = await raw('/api/rooms/abcd1234/office', { headers: { host: 'office.example.com', cookie: ck } })
    assert.equal(pubApi.status, 200)
    const pubNo = await raw('/api/rooms/abcd1234/office', { headers: { host: 'office.example.com' } })
    assert.equal(pubNo.status, 401)

    // 방을 지우면 오피스 상태 파일도 같이 지운다
    await api('rooms/abcd1234/delete', {})
    assert.equal(fs.existsSync(sf), false)
  } finally {
    child.kill('SIGKILL'); await nap(150)
    fs.rmSync(home, { recursive: true, force: true })
  }
})
