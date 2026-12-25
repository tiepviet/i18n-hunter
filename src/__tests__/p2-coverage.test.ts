import { afterEach, describe, expect, it } from 'vitest'
import { runCli, type CliIo } from '../cli-runner.js'
import { scanForHardcodedStrings } from '../scanner.js'
import { createFileTransformPlan } from '../transform.js'
import { createTempProject, type TempProject } from './helpers/temp-project.js'

let project: TempProject | undefined

afterEach(() => {
  project?.cleanup()
  project = undefined
})

function io(): { io: CliIo; output: () => { stdout: string; stderr: string } } {
  let stdout = ''
  let stderr = ''
  return {
    io: {
      cwd: () => project!.root,
      stdout: (value: string) => {
        stdout += value
      },
      stderr: (value: string) => {
        stderr += value
      },
    },
    output: () => ({ stdout, stderr }),
  }
}

describe('P2 regression coverage', () => {
  it('injects the hook without gluing it to a license comment', async () => {
    const source = `<script setup>\n// license\nconst title = 'Hello there'\n</script>\n`
    project = createTempProject()
    project.write('src/App.vue', source)
    const report = await scanForHardcodedStrings({ scanPaths: ['src'] }, project.root)
    const plan = await createFileTransformPlan(source, 'src/App.vue', report.findings)

    expect(plan.content).toContain('const { t } = useI18n()\n// license\nconst title = t(')
  })

  it('stays green with --fail-on never when no error diagnostics exist', async () => {
    project = createTempProject()
    project.write('src/App.vue', '<template><div>Hello</div></template>')
    const context = io()

    const exit = await runCli(
      ['scan', '--fail-on', 'never', '--filename', 'p2-never-clean'],
      context.io,
    )

    expect(exit).toBe(0)
    expect(context.output().stderr).not.toMatch(/E_PARSE_FAILED|E_UNSUPPORTED_TRANSFORM/)
  })

  it('ignores error diagnostics with --fail-on never', async () => {
    project = createTempProject()
    project.write('src/App.vue', '<template><div>Hello</div></template>')
    project.write('src/Broken.vue', '<template><div>Broken')
    const context = io()

    const exit = await runCli(
      ['scan', '--fail-on', 'never', '--filename', 'p2-never-broken'],
      context.io,
    )

    expect(exit).toBe(0)
    expect(context.output().stderr).toContain('E_PARSE_FAILED')
  })

  it('fails on error diagnostics with --fail-on error|warning', async () => {
    project = createTempProject()
    project.write('src/App.vue', '<template><div>Hello</div></template>')
    project.write('src/Broken.vue', '<template><div>Broken')

    const errorContext = io()
    await expect(
      runCli(['scan', '--fail-on', 'error', '--filename', 'p2-fail-error'], errorContext.io),
    ).resolves.toBe(2)
    expect(errorContext.output().stderr).toContain('E_PARSE_FAILED')

    const warningContext = io()
    await expect(
      runCli(['scan', '--fail-on', 'warning', '--filename', 'p2-fail-warning'], warningContext.io),
    ).resolves.toBe(2)
    expect(warningContext.output().stderr).toContain('E_PARSE_FAILED')
  })
})
