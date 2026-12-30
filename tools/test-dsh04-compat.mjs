/**
 * DSH 0.4.0-rc.1 兼容性静态检查。
 * 依据：upstream v0.4.0-rc.1 升级指南（v0.3.0-rc.4 / v0.4.0-alpha.1..3）与源码核对；
 * 本机运行环境已升级到 0.4.0-rc.1；本脚本只守住不依赖已移除 API、双键注入齐全与版本范围。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

let passed = 0
function check (name, fn) {
  fn()
  passed++
  console.log(`ok  ${name}`)
}

function sourceFiles () {
  const out = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === 'tools' || name === 'docs' || name === 'assets' || name === 'node_modules') continue
      const full = join(dir, name)
      const st = statSync(full)
      if (st.isDirectory()) walk(full)
      else if (name.endsWith('.js') || name.endsWith('.mjs')) out.push(full)
    }
  }
  walk(ROOT)
  return out
}

const files = sourceFiles()

check('engines.dsh 保持覆盖 0.3 与 0.4 prerelease 的范围', () => {
  assert.equal(pkg.dsh?.engines?.dsh, '>=0.2.2-rc.5', 'engines.dsh 不得收紧；0.4 兼容性判定使用 semver includePrerelease')
})

check('源码不引用 DSH 0.4 已移除或改名的 API', () => {
  const banned = [
    [/agent\/request-error/, 'agent/request-error 已由 agent/request-finish 取代'],
    [/agentCarrier/, 'agentCarrier 已移除'],
    [/parentAgentOptionsForDelegation/, 'parentAgentOptionsForDelegation 已移除'],
    [/agentLoop\.create\s*\(/, 'agentLoop.create 已移除，改用 ctx.agents.create'],
    [/@deepseek-ai\/dsh-agent-tool-presentation/, 'dsh-agent-tool-presentation 已移除'],
    [/compactionRetries/, 'compactionRetries 会成为未知键导致插件加载失败'],
    [/\.session\.search\s*\(/, 'remote.session.search 已移除，改用 searchStream'],
    [/declare\s+module\s+['"]@deepseek-ai\/dsh-llm['"]/, 'LLM 映射表声明应改到 @deepseek-ai/dsh-llm/types'],
  ]
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    for (const [pattern, why] of banned) {
      assert.equal(pattern.test(text), false, `${relative(ROOT, file)} 命中 0.4 移除 API：${why}`)
    }
  }
})

check('ctx.on / ctx.once 不使用布尔第三参（0.4 只接受 EventOptions 对象）', () => {
  const pattern = /ctx\.(?:on|once)\([\s\S]{0,300}?,\s*(?:true|false)\s*\)/
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    assert.equal(pattern.test(text), false, `${relative(ROOT, file)} 存在布尔第三参监听器写法`)
  }
})

check('客户端 remote 关联服务使用 0.3/0.4 双键注入辅助', () => {
  const main = read('client.js')
  const llm = read('client.llm.js')
  for (const [name, text, ns] of [
    ['client.js', main, 'desktopFiles'],
    ['client.js', main, 'session'],
    ['client.llm.js', llm, 'models'],
  ]) {
    assert.ok(text.includes('function injectRemoteNamespace'), `${name} 缺少 injectRemoteNamespace 辅助`)
    assert.ok(text.includes('`remote:${name}`') && text.includes('`remote.${name}`'), `${name} 未同时订阅冒号键与点号键`)
    assert.ok(text.includes(`injectRemoteNamespace(ctx, '${ns}'`), `${name} 未通过双键辅助注入 ${ns}`)
    assert.equal(text.includes("ctx.inject(['remote', 'remote."), false, `${name} 仍单独注入旧点号 remote 键`)
  }
  const injectLine = main.match(/const inject = \[([^\]]+)\]/)
  assert.ok(injectLine, 'client.js 缺少 inject 数组')
  assert.equal(injectLine[1].includes('remote.session'), false, 'inject 数组仍声明旧 remote.session 键')
  assert.ok(injectLine[1].includes("'remote'"), 'inject 数组缺少 remote 父服务')
})

check('会话内查找已移除，归档文件存在', () => {
  assert.equal(existsSync(join(ROOT, 'client.find.js')), false, 'client.find.js 仍在插件目录')
  assert.equal(existsSync(join(ROOT, '..', '_archive', 'dsh-comfort-find', 'client.find.js')), true, '归档缺少 client.find.js')
  assert.equal(pkg.files.includes('client.find.js'), false, 'files 白名单仍含 client.find.js')
})

console.log(`\n${passed} 项 DSH 0.4 兼容断言通过`)
