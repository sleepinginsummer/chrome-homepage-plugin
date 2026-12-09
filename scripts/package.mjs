import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (file) => JSON.parse(readFileSync(join(rootDir, file), 'utf8'))
const manifest = readJson('manifest.json')
const packageJson = readJson('package.json')
const packageLock = readJson('package-lock.json')
const version = manifest.version

if (packageJson.version !== version || packageLock.version !== version) {
  throw new Error(`版本不一致: manifest=${version} package=${packageJson.version} lock=${packageLock.version}`)
}

const releaseTag = process.env.RELEASE_TAG || ''
if (releaseTag && releaseTag !== `v${version}`) {
  throw new Error(`标签与 manifest 版本不一致: tag=${releaseTag} manifest=v${version}`)
}

// 扩展运行时文件清单只在这里维护，本地打包与 GitHub Release 共用。
const runtimeEntries = [
  'manifest.json',
  'background.js', 'config-store.js', 'theme.js', 'theme-controller.js', 'theme-bootstrap.js', 'theme-tokens.css', 'tabs-ops.js', 'remote-sync.js', 'extension-api.js',
  'weather-card-controller.js', 'hot-card-controller.js',
  'stock.js', 'stock-card.js', 'stock-card-controller.js',
  'metals.js', 'metals-card.js', 'metals-card-controller.js',
  'anniversary.js', 'anniversary-card.js', 'anniversary-card-controller.js',
  'i18n.js', 'search-controller.js', 'card-grid.js', 'link-card-controller.js',
  'auto-push.js', 'settings-modal.js', 'card-ui.js',
  'sync-providers.js', 'sync-remote-doc.js', 'sync-actions.js', 'sync-form.js',
  'options.html', 'options.css', 'options.js',
  'newtab.html', 'newtab.css', 'newtab.js',
  'sync-startup.js', 'hot-news.js', 'request-cache.js', 'stale-paint.js',
  'weather.js', 'weather-card.js', 'weather-card.css',
  'card-drag.js', 'card-icon.js', 'url-utils.js',
  'icons', 'assets', 'LICENSE'
]

for (const entry of runtimeEntries) {
  if (!existsSync(join(rootDir, entry))) throw new Error(`缺少打包文件: ${entry}`)
}

mkdirSync(join(rootDir, 'dist'), { recursive: true })
const relativeOutput = `dist/chrome-home-plugin-v${version}.zip`
const output = join(rootDir, relativeOutput)
rmSync(output, { force: true })

// 天气背景原图（*.jpg）已以 base64 内嵌进 *-tile.svg，独立副本只是可复现源图（仅测试引用），
// 不打进安装包，安装体积减少约 168KB。
const zipExcludePatterns = ['assets/weather-backgrounds/*.jpg']
const zipExcludeRegexes = zipExcludePatterns.map((pattern) =>
  new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`)
)
const isZipExcluded = (file) => zipExcludeRegexes.some((regex) => regex.test(file))

const zipResult = spawnSync('zip', ['-q', '-r', relativeOutput, ...runtimeEntries, '-x', ...zipExcludePatterns], {
  cwd: rootDir,
  encoding: 'utf8'
})
if (zipResult.status !== 0) {
  throw new Error(`ZIP 生成失败: ${zipResult.stderr || zipResult.stdout}`)
}

const unzipResult = spawnSync('unzip', ['-p', relativeOutput, 'manifest.json'], {
  cwd: rootDir,
  encoding: 'utf8'
})
if (unzipResult.status !== 0) throw new Error(`ZIP 校验失败: ${unzipResult.stderr}`)
const packagedManifest = JSON.parse(unzipResult.stdout)
if (packagedManifest.version !== version) throw new Error('ZIP 内 manifest 版本不正确')

const archiveListResult = spawnSync('unzip', ['-Z1', relativeOutput], {
  cwd: rootDir,
  encoding: 'utf8'
})
if (archiveListResult.status !== 0) throw new Error(`ZIP 文件清单校验失败: ${archiveListResult.stderr}`)
const archiveEntries = new Set(archiveListResult.stdout.split('\n').filter(Boolean))
const collectRuntimeFiles = (entry) => {
  const absolutePath = join(rootDir, entry)
  if (!statSync(absolutePath).isDirectory()) return [entry]
  return readdirSync(absolutePath).flatMap((child) => collectRuntimeFiles(`${entry}/${child}`))
}
for (const entry of runtimeEntries.flatMap(collectRuntimeFiles)) {
  if (isZipExcluded(entry)) {
    // 排除项若混进包里说明 -x 规则失效，同样视为打包错误。
    if (archiveEntries.has(entry)) throw new Error(`ZIP 不应包含已排除文件: ${entry}`)
    continue
  }
  if (!archiveEntries.has(entry)) throw new Error(`ZIP 缺少运行时文件: ${entry}`)
}

const checksum = createHash('sha256').update(readFileSync(output)).digest('hex')
console.log(`${checksum}  ${relativeOutput}`)
console.log(`已生成 ${relativeOutput}`)
