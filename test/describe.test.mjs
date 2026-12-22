// The "Describe" step of actions/auto-pr (describe.sh), with a stub npx in place
// of Claude Code and a stub gh: what each is given, never a real call.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { ROOT, tempDir } from './helpers.mjs'

// Each stub logs its arguments and the GH_TOKEN it sees.
function describe(t, env = {}) {
  const dir = tempDir(t)
  const stub = (name, reply) =>
    writeFileSync(
      join(dir, name),
      `#!/bin/sh\necho "token=\${GH_TOKEN-unset} $*" > "$RUNNER_TEMP/${name}.log"\n${reply}\n`,
      { mode: 0o755 },
    )
  stub('npx', `cat > /dev/null\necho '{"is_error":false,"result":"## Summary"}'`)
  stub('gh', '')
  const result = spawnSync('bash', [join(ROOT, 'actions', 'auto-pr', 'describe.sh')], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      RUNNER_TEMP: dir,
      GH_TOKEN: 'secret',
      GH_REPO: 'o/r',
      GITHUB_REF_NAME: 'feat/x',
      PR_URL: 'https://github.com/o/r/pull/7',
      PR_LABEL: 'feat',
      AUTO_BASE_BRANCH: 'dev',
      CLAUDE_CODE: 'claude-code',
      AUTO_DESCRIBE_MODEL: 'claude-haiku-5-5',
      ...env,
    },
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  const log = name => {
    const file = join(dir, `${name}.log`)
    return existsSync(file) ? readFileSync(file, 'utf8') : ''
  }
  return { npx: log('npx'), gh: log('gh') }
}

test('Claude does not get GH_TOKEN; the update of the PR does', t => {
  const { npx, gh } = describe(t)
  assert.match(npx, /^token=unset .*claude-code/)
  assert.match(gh, /^token=secret api -X PATCH repos\/o\/r\/pulls\/7 /)
})

test('the effort is passed on, except to Haiku 4.x', t => {
  const AUTO_DESCRIBE_EFFORT = 'low'
  assert.match(describe(t, { AUTO_DESCRIBE_EFFORT }).npx, /--effort low/)
  const haiku4 = describe(t, { AUTO_DESCRIBE_EFFORT, AUTO_DESCRIBE_MODEL: 'claude-haiku-4-5' })
  assert.match(haiku4.npx, /--model claude-haiku-4-5/)
  assert.doesNotMatch(haiku4.npx, /--effort/)
})
