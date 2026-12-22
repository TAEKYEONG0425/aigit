// @피클·@태경 호출 구분(12-22): 자동완성의 공통 항목(전체·피클·all·모두·태경)이 서버 room.mjs에서도 정확히 동작한다.
//  · @피클: 방의 피클 참가자(금콩·태콩·귤콩 …)만 부르고 닷·크루 같은 비피클은 깨우지 않는다
//  · @태경: 방 주인(참가자가 아님)을 부르는 글 — @태경만 있으면 「부름 없음」으로 넘어가 전원을 깨우지 않는다
//  · 섞어 부르면(@태경 @금콩, @피클 @병석) 각각 맞는 사람만 호출한다
//  · 부름이 없는 글·@all/@모두/@전체·개별 @이름은 기존 그대로다
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as R from '../room.mjs'

const WHO = [
  { name: '금콩 - 피클', machine: 'pickle', pickleId: 'pk_geum' },
  { name: '태콩 - 피클', machine: 'pickle', pickleId: 'pk_tae' },
  { name: '귤콩 - 피클', machine: 'pickle', pickleId: 'pk_gyul' },
  { name: '병석 - Dot 브라우저', machine: 'dotbrowser', harness: 'dots' },
  { name: '크루 - 집 PC', machine: 'local', harness: 'claude' },
]
function room(who = WHO) {
  const r = R.newChat({ who })
  for (const p of r.people) p.state = 'joined'   // 다 들어와 있는 방
  return r
}
const pid = (r, short) => r.people.find((p) => p.name.split(' - ')[0] === short).id
const wake = (r) => Object.keys(r.active || {}).sort()

test('called: @피클은 피클 참가자만 — 닷·크루는 빠진다', () => {
  const r = room()
  assert.deepEqual(R.called(r, '@피클 회의 시작').sort(), [pid(r, '금콩'), pid(r, '태콩'), pid(r, '귤콩')].sort())
  assert.deepEqual(R.called(r, '@피클님 확인해 줘').sort(), [pid(r, '금콩'), pid(r, '태콩'), pid(r, '귤콩')].sort())
  assert.deepEqual(R.called(r, '@피클에게 물어봐').sort(), [pid(r, '금콩'), pid(r, '태콩'), pid(r, '귤콩')].sort())
  // 초대 중인 피클도 부른다(같은 방 참가자), 나간 피클은 빠진다
  r.people.find((p) => p.name.startsWith('귤콩')).state = 'invited'
  r.people.find((p) => p.name.startsWith('태콩')).state = 'left'
  assert.deepEqual(R.called(r, '@피클').sort(), [pid(r, '금콩'), pid(r, '귤콩')].sort())
})

test('called: @태경은 참가자가 아니다 — called는 비고 addressed가 참이다', () => {
  const r = room()
  assert.deepEqual(R.called(r, '@태경'), [])
  assert.deepEqual(R.called(r, '@태경 오늘 뭐 해야 해'), [])
  assert.equal(R.addressed(r, '@태경'), true)
  assert.equal(R.addressed(r, '@태경님 안녕'), true)
  assert.equal(R.addressed(r, '@태경아 봐'), true)
  assert.equal(R.addressed(r, '안녕'), false)
})

test('chatTell: @피클만 있으면 피클만 깨어난다(닷·크루 안 깨움)', () => {
  const r = room()
  R.chatTell(r, '@피클 오늘 일정 정리해 줘')
  assert.deepEqual(wake(r), [pid(r, '금콩'), pid(r, '태콩'), pid(r, '귤콩')].sort())
  assert.ok(!wake(r).includes(pid(r, '병석')))
  assert.ok(!wake(r).includes(pid(r, '크루')))
})

test('chatTell: @태경만 있으면 아무도 안 깨어난다(전원 호출로 넘어가지 않음)', () => {
  const r = room()
  R.chatTell(r, '@태경')
  assert.equal(r.turn, null)
  assert.deepEqual(wake(r), [])
  const n = r.messages.length
  R.chatTell(r, '@태경 메모해 둬')
  assert.equal(r.messages.length, n + 1, '주인 글은 방에 남는다')
  assert.deepEqual(wake(r), [])
})

test('chatTell: @피클 @병석 — 피클 모두와 병석만 부른다(크루는 빠짐)', () => {
  const r = room()
  assert.deepEqual(R.called(r, '@피클 @병석 확인해 줘').sort(), [pid(r, '금콩'), pid(r, '태콩'), pid(r, '귤콩'), pid(r, '병석')].sort())
  R.chatTell(r, '@피클 @병석 확인해 줘')
  assert.deepEqual(wake(r), [pid(r, '금콩'), pid(r, '태콩'), pid(r, '귤콩'), pid(r, '병석')].sort())
  assert.ok(!wake(r).includes(pid(r, '크루')))
})

test('chatTell: @태경 @금콩 — 금콩만 부른다', () => {
  const r = room()
  assert.deepEqual(R.called(r, '@태경 @금콩 이거 봐'), [pid(r, '금콩')])
  R.chatTell(r, '@태경 @금콩 이거 봐')
  assert.deepEqual(wake(r), [pid(r, '금콩')])
})

test('chatTell: @전체·@all·@모두는 방의 모든 참가자(기존 그대로)', () => {
  for (const tag of ['@전체', '@all', '@모두']) {
    const r = room()
    R.chatTell(r, `${tag} 의견 줘`)
    assert.equal(R.called(r, `${tag} 의견 줘`).length, 5, `${tag}: 다섯 명 모두`)
    assert.equal(wake(r).length, 5, `${tag}: 다섯 명 모두 깨어남`)
  }
})

test('chatTell: 부름이 없는 글은 전원을 깨운다(기존 그대로)', () => {
  const r = room()
  assert.equal(R.addressed(r, '오늘 일정 알려줘'), false)
  R.chatTell(r, '오늘 일정 알려줘')
  assert.equal(wake(r).length, 5)
})

test('chatTell: 개별 @이름은 그 사람만(기존 그대로)', () => {
  const r = room()
  assert.deepEqual(R.called(r, '@금콩 확인해 줘'), [pid(r, '금콩')])
  R.chatTell(r, '@금콩 확인해 줘')
  assert.deepEqual(wake(r), [pid(r, '금콩')])
  assert.deepEqual(R.called(r, '@금콩이 확인'), [pid(r, '금콩')])
  assert.deepEqual(R.called(r, '@금 확인'), [])
})

test('이메일·긴 낱말 속 @는 부름이 아니다', () => {
  const r = room()
  assert.equal(R.addressed(r, 'xorud8584@naver.com 으로 보내'), false)
  assert.equal(R.addressed(r, 'abc@피클.com'), false)
  assert.equal(R.addressed(r, '@피클방'), false)
  assert.equal(R.addressed(r, '@태경이네'), false)
  assert.deepEqual(R.called(r, 'abc@피클.com'), [])
  R.chatTell(r, 'abc@피클.com')
  assert.equal(wake(r).length, 5, '부름이 없으니 기존처럼 전원')
})

test('피클이 없는 방의 @피클 — 아무도 안 깨우고 전원 호출로도 안 넘어간다', () => {
  const r = room([{ name: '병석 - Dot 브라우저', machine: 'dotbrowser', harness: 'dots' }, { name: '크루 - 집 PC', machine: 'local', harness: 'claude' }])
  assert.deepEqual(R.called(r, '@피클'), [])
  assert.equal(R.addressed(r, '@피클'), true)
  R.chatTell(r, '@피클')
  assert.deepEqual(wake(r), [])
})

test('회의(tell): @태경만 있으면 진행자를 부르지 않고, @피클은 피클만 부른다', () => {
  const r = R.newRoom({ topic: 't', rounds: 1, mod: 0, who: WHO.map((w) => ({ name: w.name, machine: w.machine, pickleId: w.pickleId })) })
  r.people.forEach((p) => (p.state = 'joined'))
  R.begin(r)
  R.tell(r, '@태경 메모')
  assert.deepEqual(r.calls, [], '@태경만 있으면 진행자를 끌어오지 않는다')
  R.tell(r, '@피클')
  assert.deepEqual([...r.calls].sort(), [pid(r, '금콩'), pid(r, '태콩'), pid(r, '귤콩')].sort())
})
