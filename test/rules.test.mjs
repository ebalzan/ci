// THE list of work types (config/types.json) must be well-formed and is
// what every reader sees. Plus the shipped JSON rules must be valid for the
// GitHub API shapes `sync` sends.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, matchesGlob } from 'node:path'
import { test } from 'node:test'

import { deepMerge, diffTopLevel, stripDocKeys } from '../lib/config.mjs'
import commitlintConfig, { types } from '../commitlint.config.mjs'
import { ROOT } from './helpers.mjs'

test('types.json: release, color, minor types first; every reader sees it', () => {
  const fromFile = stripDocKeys(
    JSON.parse(readFileSync(join(ROOT, 'config', 'types.json'), 'utf8')),
  )
  const order = Object.keys(fromFile)
  const releases = order.map(type => fromFile[type].release)
  for (const [type, { release, color }] of Object.entries(fromFile)) {
    assert.ok(['minor', 'patch'].includes(release), `${type}: release must be minor or patch`)
    assert.match(color, /^[0-9A-F]{6}$/, `${type}: label color`)
  }
  assert.deepEqual(
    releases,
    [...releases].sort((a, b) => (a === b ? 0 : a === 'minor' ? -1 : 1)),
    'minor types come first: the release PR title takes the first type present',
  )

  assert.equal(
    fromFile.feat?.release,
    'minor',
    'feat must be minor: git-cliff bumps it minor whatever the config says',
  )

  assert.deepEqual(types, order)
  assert.deepEqual(commitlintConfig.rules['type-enum'][2], order)
})

test('deepMerge: objects merge, arrays and scalars are replaced', () => {
  const base = { a: 1, nested: { x: 1, y: 2 }, list: [1, 2] }
  const merged = deepMerge(base, { nested: { y: 3 }, list: [9], b: true })
  assert.deepEqual(merged, { a: 1, nested: { x: 1, y: 3 }, list: [9], b: true })
  assert.deepEqual(base.nested, { x: 1, y: 2 }, 'the base is not mutated')
})

test('stripDocKeys drops top-level $ keys only', () => {
  assert.deepEqual(stripDocKeys({ $comment: 'x', a: { $keep: 1 } }), { a: { $keep: 1 } })
})

test('diffTopLevel reports changed and unset keys', () => {
  assert.deepEqual(diffTopLevel({ a: 1, b: 'x', c: true }, { a: 1, b: 'y' }), [
    ['b', '"y"', '"x"'],
    ['c', '(unset)', 'true'],
  ])
})

test('shipped rulesets are well-formed and managed', () => {
  const dir = join(ROOT, 'config', 'rulesets')
  const files = readdirSync(dir).filter(file => file.endsWith('.json'))
  assert.ok(files.length > 0)
  const names = new Set()
  for (const file of files) {
    const ruleset = stripDocKeys(JSON.parse(readFileSync(join(dir, file), 'utf8')))
    assert.ok(ruleset.name?.startsWith('ci: '), `${file}: name must start with "ci: " (pruning)`)
    assert.ok(!names.has(ruleset.name), `${file}: duplicate name`)
    names.add(ruleset.name)
    const prefix = { branch: 'refs/heads/', tag: 'refs/tags/' }[ruleset.target]
    assert.ok(prefix, `${file}: target`)
    assert.ok(['active', 'disabled', 'evaluate'].includes(ruleset.enforcement), file)
    assert.ok(Array.isArray(ruleset.rules) && ruleset.rules.length > 0, file)
    const refs = ruleset.conditions?.ref_name?.include ?? []
    assert.ok(refs.length > 0 && refs.every(ref => ref.startsWith(prefix)), file)
  }
})

const ruleset = file => JSON.parse(readFileSync(join(ROOT, 'config', 'rulesets', file), 'utf8'))
const mergeMethods = ({ rules }) =>
  rules.find(rule => rule.type === 'pull_request').parameters.allowed_merge_methods

test('a release tag never moves or goes away; the major tag still moves', () => {
  const { enforcement, conditions, rules, bypass_actors } = ruleset('protect-release-tags.json')
  assert.equal(enforcement, 'active')
  assert.equal(bypass_actors, undefined)
  // No `creation`: the Release workflow creates the tag.
  assert.deepEqual(rules.map(rule => rule.type).sort(), ['deletion', 'update'])
  const [pattern] = conditions.ref_name.include
  assert.ok(matchesGlob('refs/tags/v2.3.2', pattern))
  assert.ok(!matchesGlob('refs/tags/v2', pattern))
})

test('main and dev are never force-pushed and stay linear: the release only fast-forwards them', () => {
  for (const [file, ref] of [
    ['protect-main.json', 'refs/heads/main'],
    ['protect-dev.json', 'refs/heads/dev'],
  ]) {
    const { enforcement, conditions, rules } = ruleset(file)
    assert.equal(enforcement, 'active', file)
    assert.deepEqual(conditions.ref_name.include, [ref], file)
    for (const type of ['non_fast_forward', 'required_linear_history']) {
      assert.ok(
        rules.some(rule => rule.type === type),
        `${file}: ${type}`,
      )
    }
  }
})

test('work PRs squash into dev; only the Release workflow updates main', () => {
  const dev = ruleset('require-pull-request.json')
  assert.deepEqual(dev.conditions.ref_name.include, ['refs/heads/dev'])
  assert.deepEqual(mergeMethods(dev), ['squash'])
  const main = ruleset('require-release-pr.json')
  assert.deepEqual(main.conditions.ref_name.include, ['refs/heads/main'])
  // No merge button on main: updates are restricted to the bypass list.
  assert.deepEqual(
    main.rules.map(rule => rule.type),
    ['update'],
  )
  assert.deepEqual(
    main.bypass_actors.map(actor => [actor.actor_type, actor.actor_id]),
    [['Integration', 15368]],
  )
  // The release fast-forwards main and dev with GITHUB_TOKEN.
  for (const { bypass_actors } of [dev, main]) {
    assert.ok(
      bypass_actors.some(actor => actor.actor_type === 'Integration' && actor.actor_id === 15368),
    )
  }
})

test('repo settings: PR-title squash commits only — no merge commits, no rebase', () => {
  const settings = JSON.parse(readFileSync(join(ROOT, 'config', 'repo-settings.json'), 'utf8'))
  assert.equal(settings.allow_squash_merge, true)
  assert.equal(settings.squash_merge_commit_title, 'PR_TITLE')
  assert.equal(settings.allow_merge_commit, false)
  assert.equal(settings.allow_rebase_merge, false)
})
