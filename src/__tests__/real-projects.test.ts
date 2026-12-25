import { describe, expect, it } from 'vitest'
import { discoverSourceFiles } from '../discovery.js'
import { parseVueSource } from '../vue-parser.js'
import { createTempProject } from './helpers/temp-project.js'

// Each case reproduces code found while running the tool on open-source Vue projects.

const parse = (source: string) => parseVueSource(source, 'src/A.vue')
const template = async (source: string): Promise<string[]> =>
  (await parse(`<template><div>${source}</div></template>`)).candidates.map(({ value }) => value)
const script = async (source: string): Promise<string[]> =>
  (await parse(`<script setup lang="ts">\n${source}\n</script>`)).candidates.map(
    ({ value }) => value,
  )

describe('text that was missed', () => {
  it('reads component text props but not the same names on native elements', async () => {
    expect(
      await template(`
        <UPageCard description="Shown publicly" />
        <UTooltip text="Archive" />
        <Column header="Status" />
        <NuxtLink text="sm gray" />
        <CTable caption="top" />
        <p description="native" text="Native">Body</p>`),
    ).toEqual(['Shown publicly', 'Archive', 'Status', 'Body'])
  })

  it('reads labels in bound arrays and objects', async () => {
    expect(
      await template(
        `<USelect :items="[{ label: 'All', value: 'all' }, { label: ok ? 'On' : 'Off' }]" />`,
      ),
    ).toEqual(['All', 'On', 'Off'])
  })

  it('reads tooltip and popover directives', async () => {
    expect(
      await template(`
        <b v-tooltip="'Current project'" />
        <b v-tooltip="{ value: 'Open file', placement: 'top' }" />
        <b v-c-popover="{ header: 'x', content: 'Popover body' }" />`),
    ).toEqual(['Current project', 'Open file', 'Popover body'])
  })

  it('reads table headers, quoted attribute keys and conditional labels', async () => {
    expect(
      await script(`
        const columns = [{ header: 'Status', accessorKey: 'status' }]
        const box = h(Box, { 'aria-label': 'Select all' })
        const cell = h('Main', { class: 'text-right' }, 'Amount')
        const team = { avatar: { src: '/a.png', alt: 'Team logo' } }
        const page = { title: isNew ? 'New user' : 'Edit user', label: name || 'Untitled' }`),
    ).toEqual(['Status', 'Select all', 'Amount', 'Team logo', 'New user', 'Edit user', 'Untitled'])
  })

  it('reads validation messages', async () => {
    expect(
      await script(`
        import * as z from 'zod'
        const schema = z.object({
          email: z.email('Invalid email'),
          kind: z.literal('Admin user').default('Admin user'),
          name: z.string().min(2, 'Too short'),
        })
        const rules = [(v) => !!v || 'Password is required']
        const check = (rule, value, callback) => callback(new Error('Passwords differ'))
        const other = new Error('Developer message')`),
    ).toEqual(['Invalid email', 'Too short', 'Password is required', 'Passwords differ'])
  })

  it('reads project notification helpers', async () => {
    expect(
      await script(`
        proxy.$modal.msgSuccess('修改成功')
        proxy.$modal.confirm('Delete this item?')
        store.app.sendNotification('Not shown')
        app.sendNotification('Push enabled!')
        showError('Try again')
        socket.sendMessage('Hello there')
        modal.open('ConfirmDialog')`),
    ).toEqual(['修改成功', 'Delete this item?', 'Push enabled!', 'Try again'])
  })

  it('scans source directories named like build output', () => {
    const project = createTempProject()
    try {
      const files = [
        'src/views/build/A.vue',
        'src/out/B.vue',
        'build/C.vue',
        'packages/x/build/D.vue',
      ]
      for (const file of files) project.write(file, '<template><p>Text</p></template>')
      expect(discoverSourceFiles(project.root, { scanPaths: ['.'] }).files).toEqual([
        'src/out/B.vue',
        'src/views/build/A.vue',
      ])
    } finally {
      project.cleanup()
    }
  })

  it('accepts an empty component file', async () => {
    expect(await parse('\n')).toEqual({ candidates: [], diagnostics: [] })
  })
})

describe('values that are not text', () => {
  it('leaves props that name a data field', async () => {
    expect(
      await template(`<VSelect item-title="state" optionLabel="name" label="State" />`),
    ).toEqual(['State'])
    expect(
      await script(`
        const tree = { children: 'children', label: 'name' }
        const same = { label: 'label' }
        const camel = { label: 'deptName', value: 'deptId' }
        const column = { name: 'name', label: 'Name' }`),
    ).toEqual(['Name'])
  })

  it('leaves translation keys, icon names, CSS classes, numbers and bare markup', async () => {
    expect(
      await script(`
        const link = { title: 'settings.about.title' }
        const variants = { warning: 'border-warning/15 bg-warning/10', error: 'text-red-500' }
        const cards = [{ text: '35,000' }, { label: '2020' }]
        ElMessageBox.alert('</div>')`),
    ).toEqual([])
    expect(
      await template(`
        <v-icon>mdi-pencil</v-icon><v-icon>{{ on ? 'mdi-stop' : 'mdi-play' }}</v-icon>
        <i class="material-icons">home</i><h4>$1,839.00</h4>
        <p>Run <code>npm install</code></p>`),
    ).toEqual(['Run'])
  })

  it('leaves generated commands but keeps generated sentences', async () => {
    expect(
      await script(`
        const run = lines.map((line) => \`RUN \${line}\`)
        const env = entries.map((entry) => \`ENV \${entry.key}=\${entry.value}\`)
        const title = computed(() => \`Convert \${a} into another file\`)
        const cron = computed(() => 'W')`),
    ).toEqual(['Convert ${a} into another file'])
  })

  it('mentions only positions that hold text', async () => {
    const { diagnostics } = await parse(`<template><div>
      <a v-if="open" v-model="x" :key="1" @click="go" />
      <a @click="track('Open menu')" />
    </div></template>`)
    expect(diagnostics.map(({ message, lineNumber }) => [message, lineNumber])).toEqual([
      ['Text in @click is not extracted; translate it by hand', 3],
    ])
  })
})
