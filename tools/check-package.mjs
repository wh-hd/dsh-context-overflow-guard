#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const check = (condition, message) => { if (!condition) failures.push(message) }
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')
const exists = (relative) => fs.existsSync(path.join(root, relative))

const manifest = JSON.parse(read('package.json'))
check(manifest.type === 'module', 'package.json: type must be module')
check(typeof manifest.name === 'string' && manifest.name.length > 0, 'package.json: name is required')
check(!/^@deepseek/.test(manifest.name), 'package.json: do not use an official-looking scope')
check(typeof manifest.version === 'string' && /^\d+\.\d+\.\d+/.test(manifest.version), 'package.json: version must be semver')
check(manifest.dsh?.bundle?.patch === './cordis.patch.yml', 'package.json: dsh.bundle.patch must be ./cordis.patch.yml')
check(typeof manifest.engines?.dsh === 'string' && manifest.engines.dsh.length > 0, 'package.json: engines.dsh is required')
check(typeof manifest.engines?.node === 'string' && manifest.engines.node.length > 0, 'package.json: engines.node is required')
check(manifest.exports?.['.'] === './index.js', 'package.json: exports["."] must be ./index.js')
check(manifest.exports?.['./package.json'] === './package.json', 'package.json: export ./package.json for display metadata fallback')
check(manifest.exports?.['./locale/*.json'] === './locale/*.json', 'package.json: export locales')
check(manifest.exports?.['./icon'] === './icon.svg', 'package.json: export ./icon')

const required = ['index.js', 'cordis.patch.yml', 'icon.svg', 'locale/en.json', 'locale/zh.json', 'README.md', 'README.zh.md', 'LICENSE', 'CHANGELOG.md']
for (const relative of required) check(exists(relative), `missing required file: ${relative}`)
check(manifest.files.includes('index.js'), 'package.json: files must include index.js')
check(manifest.files.includes('cordis.patch.yml'), 'package.json: files must include cordis.patch.yml')
check(manifest.files.includes('icon.svg'), 'package.json: files must include icon.svg')
check(manifest.files.includes('locale/*.json'), 'package.json: files must include locale/*.json')

const patch = read('cordis.patch.yml')
check(patch.includes('- insert:'), 'cordis.patch.yml: expected an insert list')
check(/id:\s*context-overflow-guard\b/.test(patch), 'cordis.patch.yml: missing context-overflow-guard row id')
check(patch.includes(`name: ${manifest.name}`), 'cordis.patch.yml: row name must match package name')

const localeFiles = fs.readdirSync(path.join(root, 'locale')).filter(file => file.endsWith('.json'))
check(localeFiles.includes('en.json'), 'locale: en.json is required')
check(localeFiles.includes('zh.json'), 'locale: zh.json is required')
for (const file of localeFiles) {
  let data
  try { data = JSON.parse(read(`locale/${file}`)) } catch (error) { failures.push(`locale/${file}: invalid JSON (${error.message})`); continue }
  check(typeof data.meta?.title === 'string' && data.meta.title.length > 0, `locale/${file}: meta.title is required`)
  check(typeof data.meta?.description === 'string' && data.meta.description.length > 0, `locale/${file}: meta.description is required`)
  if (typeof data.meta?.detail === 'string') {
    const detailPath = path.join(root, data.meta.detail)
    check(fs.existsSync(detailPath), `locale/${file}: meta.detail points to a missing file`)
  }
}

const iconPath = path.join(root, 'icon.svg')
if (exists('icon.svg')) {
  const icon = fs.readFileSync(iconPath)
  const svg = icon.toString('utf8')
  check(icon.byteLength <= 256 * 1024, 'icon.svg: must be at most 256 KiB')
  check(/<svg\b/.test(svg) && /viewBox="0 0 36 36"/.test(svg), 'icon.svg: expected a 36x36 viewBox')
  check(!/<(script|style|foreignObject|text|image)\b/i.test(svg), 'icon.svg: keep the icon self-contained SVG geometry only')
  check(!/\son\w+\s*=/.test(svg), 'icon.svg: event handler attributes are not allowed')
}

const tests = exists('tests') ? fs.readdirSync(path.join(root, 'tests')).filter(file => file.endsWith('.test.mjs')) : []
check(tests.length > 0, 'tests: at least one *.test.mjs file is required')

if (failures.length > 0) {
  process.stderr.write(`package check failed (${failures.length}):\n- ${failures.join('\n- ')}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`package check: OK (${manifest.name}@${manifest.version}, ${tests.length} test file(s), ${localeFiles.length} locale(s))\n`)
}
