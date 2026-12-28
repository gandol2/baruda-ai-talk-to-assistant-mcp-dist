/**
 * 채널이 시작한 턴에서 "이 PC 밖으로 게시"하는 셸 명령을 가려내는 순수 함수 모음(입출력 없음).
 *
 *   judge(command, 'bash' | 'ps') → { decision: 'deny' | 'ask' } 또는 null(관여하지 않음)
 *
 * 명령 문자열을 정규식에 통째로 대지 않고, 셸 문법(따옴표·이스케이프·heredoc·주석·치환)을 읽어
 * "실제로 실행되는 명령"의 이름과 인자만 본다. 완전한 셸 해석기가 아니다. 스크립트 파일 안의 명령,
 * 다른 프로그램이 대신 실행하는 명령 등은 보지 못한다. 최종 방어는 Claude Code 의 권한 승인이다.
 */

export type Dialect = 'bash' | 'ps' | 'cmd'
export type Verdict = { decision: 'deny' | 'ask' } | null

type Part = { t: 'lit'; s: string } | { t: 'var'; name: string; quoted: boolean; def?: string } | { t: 'sub' }
type Word = { parts: Part[]; quoted: boolean; startsQuoted: boolean }
type Cmd = { words: Word[]; stdin: string[]; from?: Cmd; invoked: boolean }
type Arg = { v: string; dyn: boolean }

const MAX_LENGTH = 1_000_000
const MAX_WORK = 3_000_000
const MAX_NEST = 40
const MAX_REPARSE = 8
const MAX_VALUE = 8192

class TooComplex extends Error {}

// ── 1. 읽기 ────────────────────────────────────────────────────────────────

function parse(src: string, dialect: Dialect): Cmd[] {
  const out: Cmd[] = []
  const n = src.length
  const esc = dialect === 'bash' ? '\\' : dialect === 'ps' ? '`' : '^'
  let pos = 0

  const newCmd = (): Cmd => ({ words: [], stdin: [], invoked: false })

  /** heredoc 본문(따옴표 없는 구분자)은 셸이 $( ) 와 백틱을 실행한다. 그 부분만 다시 읽는다. */
  function substitutionsIn(body: string, nest: number): void {
    const saved = { src, pos }
    src = body
    pos = 0
    while (pos < src.length) {
      const c = src[pos]
      if (c === '\\') pos += 2
      else if (c === '$' && src[pos + 1] === '(' && src[pos + 2] !== '(') {
        pos += 2
        list(')', nest + 1)
      } else if (c === '`') {
        pos++
        list('`', nest + 1)
      } else pos++
    }
    src = saved.src
    pos = saved.pos
  }

  function readName(): string {
    const start = pos
    if (/[?$!#@*0-9]/.test(src[pos] ?? '')) return src[pos++]
    while (pos < src.length && /[A-Za-z0-9_]/.test(src[pos])) pos++
    if (dialect === 'ps' && src[pos] === ':' && /[A-Za-z_]/.test(src[pos + 1] ?? '')) {
      pos++
      while (pos < src.length && /[A-Za-z0-9_]/.test(src[pos])) pos++
    }
    return src.slice(start, pos)
  }

  /** `$` 에서 시작. 변수·치환이면 part 를 더하고 true. */
  function dollar(parts: Part[], quoted: boolean, nest: number): boolean {
    const next = src[pos + 1] ?? ''
    if (next === '(') {
      if (dialect === 'bash' && src[pos + 2] === '(') {
        // 산술 $(( )) — 괄호 짝만 맞춰 건너뛴다.
        let depth = 0
        for (pos += 1; pos < src.length; pos++) {
          if (src[pos] === '(') depth++
          else if (src[pos] === ')' && --depth === 0) break
        }
        pos++
        parts.push({ t: 'sub' })
        return true
      }
      pos += 2
      list(')', nest + 1)
      parts.push({ t: 'sub' })
      return true
    }
    if (next === '{') {
      const end = src.indexOf('}', pos + 2)
      const body = end < 0 ? src.slice(pos + 2) : src.slice(pos + 2, end)
      pos = end < 0 ? src.length : end + 1
      const m = /^([A-Za-z_][\w:]*)(?::?[-=]([\s\S]*))?$/.exec(body)
      parts.push(m ? { t: 'var', name: m[1].toLowerCase(), quoted, def: m[2] } : { t: 'sub' })
      return true
    }
    if (!/[A-Za-z_0-9?$!#@*]/.test(next)) return false
    pos++
    parts.push({ t: 'var', name: readName().toLowerCase(), quoted })
    return true
  }

  const lit = (parts: Part[], s: string): void => {
    const last = parts[parts.length - 1]
    if (last?.t === 'lit') last.s += s
    else parts.push({ t: 'lit', s })
  }

  /** bash $'...' */
  function ansiC(parts: Part[]): void {
    let s = ''
    for (pos += 2; pos < src.length && src[pos] !== "'"; pos++) {
      if (src[pos] !== '\\') {
        s += src[pos]
        continue
      }
      const rest = src.slice(pos + 1, pos + 6)
      const m = /^(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|([0-7]{1,3}))/.exec(rest)
      if (m) {
        s += String.fromCharCode(parseInt(m[1] ?? m[2] ?? m[3], m[3] ? 8 : 16))
        pos += m[0].length
      } else {
        const c = src[++pos] ?? ''
        s += c === 'n' ? '\n' : c === 't' ? '\t' : c
      }
    }
    pos++
    lit(parts, s)
  }

  function doubleQuoted(parts: Part[], nest: number): void {
    lit(parts, '')
    pos++
    while (pos < src.length) {
      const c = src[pos]
      if (c === '"') {
        if (dialect === 'ps' && src[pos + 1] === '"') {
          lit(parts, '"')
          pos += 2
          continue
        }
        pos++
        return
      }
      if (dialect === 'bash' && c === '\\' && '$`"\\\n'.includes(src[pos + 1] ?? '')) {
        if (src[pos + 1] !== '\n') lit(parts, src[pos + 1])
        pos += 2
      } else if (dialect === 'ps' && c === '`') {
        lit(parts, src[pos + 1] ?? '')
        pos += 2
      } else if (dialect !== 'cmd' && c === '$' && dollar(parts, true, nest)) {
        continue
      } else if (dialect === 'bash' && c === '`') {
        pos++
        list('`', nest + 1)
        parts.push({ t: 'sub' })
      } else {
        lit(parts, c)
        pos++
      }
    }
  }

  /** PowerShell here-string @'…'@ / @"…"@ */
  function hereString(parts: Part[], nest: number): void {
    const q = src[pos + 1]
    const start = src.indexOf('\n', pos)
    let end = start < 0 ? -1 : src.indexOf(`\n${q}@`, start)
    if (start < 0) {
      pos = src.length
      return
    }
    if (end < 0) end = src.length
    const body = src.slice(start + 1, end)
    pos = Math.min(src.length, end + 3)
    lit(parts, body)
    if (q === '"') substitutionsIn(body, nest)
  }

  /** end: 이 목록을 닫는 글자(`)` 또는 백틱). 빈 문자열이면 끝까지. */
  function list(end: '' | ')' | '`', nest: number): void {
    if (nest > MAX_NEST) throw new TooComplex()
    let cmd = newCmd()
    let parts: Part[] | null = null
    let quoted = false
    let startsQuoted = false
    let redirect = false
    let hereStringNext = false
    let pipeFrom: Cmd | undefined
    const heredocs: { delim: string; quoted: boolean; strip: boolean; cmd: Cmd }[] = []

    const open = (isQuote = false): Part[] => {
      if (!parts) {
        parts = []
        quoted = false
        startsQuoted = isQuote
      }
      if (isQuote) quoted = true
      return parts
    }
    const endWord = (): void => {
      if (!parts) return
      const word: Word = { parts, quoted, startsQuoted }
      parts = null
      if (hereStringNext) {
        cmd.stdin.push(word.parts.map(p => (p.t === 'lit' ? p.s : p.t === 'var' ? `$${p.name}` : '$_sub')).join(''))
        hereStringNext = false
      } else if (redirect) redirect = false
      else cmd.words.push(word)
    }
    const endCmd = (pipe = false): void => {
      endWord()
      redirect = false
      const done = cmd
      if (done.words.length || done.stdin.length || heredocs.some(h => h.cmd === done)) {
        done.from = pipeFrom
        out.push(done)
        pipeFrom = pipe ? done : undefined
        cmd = newCmd()
      } else if (!pipe) cmd = newCmd()
    }
    const readHeredocs = (): void => {
      for (const h of heredocs.splice(0)) {
        const lines: string[] = []
        while (pos < src.length) {
          let eol = src.indexOf('\n', pos)
          if (eol < 0) eol = src.length
          let line = src.slice(pos, eol).replace(/\r$/, '')
          pos = eol + 1
          if (h.strip) line = line.replace(/^\t+/, '')
          if (line === h.delim) break
          lines.push(line)
        }
        const body = lines.join('\n')
        h.cmd.stdin.push(body)
        if (!h.quoted) substitutionsIn(body, nest)
      }
    }

    while (pos < src.length) {
      const c = src[pos]
      const d = src[pos + 1] ?? ''

      if (c === end && end !== '') {
        pos++
        endCmd()
        return
      }
      if (c === ' ' || c === '\t' || c === '\r') {
        endWord()
        pos++
      } else if (c === '\n') {
        const continued = pipeFrom && !cmd.words.length && !parts
        if (!continued) endCmd()
        pos++
        readHeredocs()
      } else if (c === esc) {
        if (d === '\n') pos += 2
        else if (d === '\r' && src[pos + 2] === '\n') pos += 3
        else {
          lit(open(), d)
          pos += 2
        }
      } else if (c === "'" && dialect !== 'cmd') {
        const p = open(true)
        lit(p, '')
        pos++
        for (;;) {
          const close = src.indexOf("'", pos)
          if (close < 0) {
            lit(p, src.slice(pos))
            pos = src.length
            break
          }
          lit(p, src.slice(pos, close))
          pos = close + 1
          if (dialect === 'ps' && src[pos] === "'") {
            lit(p, "'")
            pos++
            continue
          }
          break
        }
      } else if (c === '"') {
        doubleQuoted(open(true), nest)
      } else if (c === '$' && dialect === 'bash' && d === "'") {
        ansiC(open(true))
      } else if (c === '$' && dialect === 'bash' && d === '"') {
        pos++
      } else if (c === '$' && dialect !== 'cmd') {
        if (!dollar(open(), false, nest)) {
          lit(open(), '$')
          pos++
        }
      } else if (c === '@' && dialect === 'ps' && (d === "'" || d === '"')) {
        hereString(open(true), nest)
      } else if (c === '`' && dialect === 'bash') {
        pos++
        open()
        list('`', nest + 1)
        open().push({ t: 'sub' })
      } else if (c === '#' && !parts && dialect !== 'cmd') {
        const eol = src.indexOf('\n', pos)
        pos = eol < 0 ? src.length : eol
      } else if (c === '<' && d === '#' && dialect === 'ps') {
        const close = src.indexOf('#>', pos + 2)
        pos = close < 0 ? src.length : close + 2
      } else if (c === '<' && d === '<' && dialect === 'bash') {
        endWord()
        if (src[pos + 2] === '<') {
          pos += 3
          hereStringNext = true
          continue
        }
        const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;&|<>()]+))/.exec(src.slice(pos, pos + 256))
        if (!m) {
          pos += 2
          continue
        }
        pos += m[0].length
        const raw = m[4] ?? ''
        heredocs.push({
          delim: m[2] ?? m[3] ?? raw.replace(/\\/g, ''),
          quoted: m[4] === undefined || raw.includes('\\'),
          strip: m[1] === '-',
          cmd,
        })
      } else if ((c === '<' || c === '>') && d === '(' && dialect === 'bash') {
        pos += 2
        list(')', nest + 1)
        open().push({ t: 'sub' })
      } else if (c === '>' || c === '<') {
        // 리다이렉션: 앞의 파일 번호(2>)는 버리고, 다음 단어(대상)도 인자로 보지 않는다.
        if (parts && /^\d+$|^\*$/.test((parts as Part[]).map(p => (p.t === 'lit' ? p.s : '?')).join(''))) parts = null
        endWord()
        pos++
        while (src[pos] === '>') pos++
        if (src[pos] === '&') {
          pos++
          while (/[0-9-]/.test(src[pos] ?? '')) pos++
        } else redirect = true
      } else if (c === '|') {
        if (d === '|') {
          endCmd()
          pos += 2
        } else {
          endCmd(true)
          pos += d === '&' ? 2 : 1
        }
      } else if (c === '&') {
        if (d === '>' && dialect === 'bash') {
          endWord()
          pos++
          continue
        }
        endCmd()
        if (d !== '&' && dialect === 'ps') cmd.invoked = true
        pos += d === '&' ? 2 : 1
      } else if (c === ';') {
        endCmd()
        pos++
      } else if (c === '(') {
        let k = pos + 1
        while (src[k] === ' ') k++
        pos++
        if (src[k] === ')') {
          endCmd()
          pos = k + 1
          continue
        }
        // 인자 자리의 ( … ) 는 값이 되는 하위 명령이다. 바깥 명령을 끊지 않는다.
        const inArgument = cmd.words.length > 0 || parts !== null
        list(')', nest + 1)
        if (inArgument) open().push({ t: 'sub' })
      } else if (c === ')') {
        endCmd()
        pos++
      } else if ((c === '{' || c === '}') && dialect === 'ps') {
        endCmd()
        pos++
      } else {
        lit(open(), c)
        pos++
      }
    }
    endCmd()
    readHeredocs()
  }

  list('', 0)
  return out
}

// ── 2. 판정 ────────────────────────────────────────────────────────────────

type Ctx = {
  level: 0 | 1 | 2
  work: number
  depth: number
  vars: Map<string, string | null>
  aliases: Map<string, string>
  /** 전체 명령에 git/gh 류 흔적이나 디코딩이 있는가(정적으로 알 수 없는 실행을 ask 로 볼지). */
  trace: boolean
}

const deny = (ctx: Ctx): void => {
  ctx.level = 2
}
const ask = (ctx: Ctx): void => {
  if (ctx.level < 1) ctx.level = 1
}

const TRACE = /(?<![\w.-])(git|gh|hub|glab)(\.exe)?(?![\w-])|send-pack|api\.github\.com|base64|encodedcommand/i
const RISKY_WORD = /^(push|publish|send-pack|pr|release|gist)$/i

function baseName(v: string): string {
  const cut = Math.max(v.lastIndexOf('/'), v.lastIndexOf('\\'))
  return v
    .slice(cut + 1)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|com|ps1)$/, '')
}

function expand(word: Word, ctx: Ctx, dialect: Dialect): Arg[] {
  let v = ''
  let dyn = false
  let split = false
  for (const p of word.parts) {
    if (p.t === 'lit') v += p.s
    else if (p.t === 'sub') dyn = true
    else {
      const known = ctx.vars.get(p.name) ?? p.def
      if (known === undefined || known === null) {
        dyn = true
        v += `$${p.name}`
      } else {
        v += known
        if (!p.quoted && dialect === 'bash' && /\s/.test(known)) split = true
      }
    }
    if (v.length > MAX_VALUE && word.parts.length > 1) {
      dyn = true
      v = v.slice(0, MAX_VALUE)
      break
    }
  }
  if (dialect === 'cmd' && /%[^%]+%|![^!]+!/.test(v)) dyn = true
  if (split) return v.split(/\s+/).filter(Boolean).map(s => ({ v: s, dyn }))
  if (dialect === 'bash' && !word.quoted && /^\{[^{}]*,[^{}]*\}$/.test(v)) return v.slice(1, -1).split(',').map(s => ({ v: s, dyn }))
  return [{ v, dyn }]
}

/** 문자열로 받은 스크립트를 다시 읽어 검사한다(bash -c, eval, iex …). */
function script(text: string, dialect: Dialect, ctx: Ctx): void {
  if (ctx.level === 2) return
  if (++ctx.depth > MAX_REPARSE) return ask(ctx)
  ctx.work += text.length
  if (ctx.work > MAX_WORK) throw new TooComplex()
  for (const cmd of parse(text, dialect)) {
    command(cmd, dialect, ctx)
    if ((ctx.level as number) === 2) break
  }
  ctx.depth--
}

function inline(args: Arg[], dialect: Dialect, ctx: Ctx): void {
  const text = args.map(a => a.v).join(' ')
  if (args.some(a => a.dyn) && (ctx.trace || TRACE.test(text))) ask(ctx)
  script(text, dialect, ctx)
}

/** 표준 입력으로 스크립트를 받는 해석기(bash <<EOF, echo … | sh, … | iex). */
function fromStdin(cmd: Cmd, dialect: Dialect, ctx: Ctx): void {
  for (const body of cmd.stdin) script(body, dialect, ctx)
  const prev = cmd.from
  if (!prev) return
  const words = prev.words.flatMap(w => expand(w, ctx, dialect))
  const name = words.length ? baseName(words[0].v) : ''
  if (prev.stdin.length) {
    for (const body of prev.stdin) script(body, dialect, ctx)
  } else if (/^(echo|printf|write-output|write)$/.test(name)) {
    inline(words.slice(1).filter(a => !/^-[neE]+$/.test(a.v)), dialect, ctx)
  } else if (dialect === 'ps' && words.length === 1 && prev.words[0]?.startsQuoted) {
    inline(words, dialect, ctx)
  } else if (ctx.trace) ask(ctx)
}

function command(cmd: Cmd, dialect: Dialect, ctx: Ctx): void {
  let args: Arg[] = []
  for (const w of cmd.words) for (const a of expand(w, ctx, dialect)) args.push(a)
  const first = cmd.words[0]

  // 변수 대입
  if (dialect === 'ps' && first?.parts[0]?.t === 'var' && !first.parts[0].quoted && !cmd.invoked) {
    const name = first.parts[0].name
    const tail = first.parts[1]?.t === 'lit' ? first.parts[1].s : ''
    let rhs: Word[] | null = null
    if (/^\+?=/.test(tail)) {
      const restOfWord: Part[] = [{ t: 'lit', s: tail.replace(/^\+?=/, '') }, ...first.parts.slice(2)]
      const hasRest = tail.replace(/^\+?=/, '') !== '' || first.parts.length > 2
      rhs = hasRest ? [{ parts: restOfWord, quoted: first.quoted, startsQuoted: first.quoted }, ...cmd.words.slice(1)] : cmd.words.slice(1)
    } else if (cmd.words[1]?.parts[0]?.t === 'lit' && /^\+?=$/.test(args[1]?.v ?? '')) rhs = cmd.words.slice(2)
    if (rhs) {
      const value = rhs.length === 1 ? expand(rhs[0], ctx, dialect) : []
      ctx.vars.set(name, value.length === 1 && !value[0].dyn && !tail.startsWith('+') ? value[0].v : null)
      if (rhs.length && !rhs[0].startsQuoted) command({ ...cmd, words: rhs }, dialect, ctx)
    }
    return
  }

  let i = 0
  const assign = (): boolean => {
    const m = /^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/.exec(args[i]?.v ?? '')
    if (!m || dialect === 'ps') return false
    ctx.vars.set(m[1].toLowerCase(), args[i].dyn || m[2] || m[3].length > MAX_VALUE ? null : m[3])
    return true
  }
  while (i < args.length && assign()) i++

  // 다른 명령을 대신 실행하는 앞머리는 건너뛴다.
  let viaXargs = false
  const skipOptions = (withValue: RegExp): void => {
    while (i < args.length && (args[i].v.startsWith('-') || /^\w+=/.test(args[i].v))) i += withValue.test(args[i].v) ? 2 : 1
  }
  while (i < args.length) {
    const name = baseName(args[i].v)
    if (/^(if|then|else|elif|do|while|until|!|\{|\}|call|\.)$/.test(args[i].v)) i++
    else if (/^(time|command|builtin|exec|coproc|nohup|setsid|winpty|stdbuf|doas|sudo|env|nice|npx|bunx)$/.test(name)) {
      i++
      skipOptions(/^(-u|-g|-n|--user|--group)$/)
      while (i < args.length && assign()) i++
    } else if (name === 'timeout') {
      i++
      skipOptions(/^(-s|-k|--signal|--kill-after)$/)
      i++
    } else if (name === 'watch' || name === 'flock') {
      i++
      skipOptions(/^(-n|-w|-E|--interval|--timeout)$/)
      if (name === 'flock') i++
      if (i === args.length - 1) return inline([args[i]], 'bash', ctx)
    } else if (name === 'xargs') {
      i++
      viaXargs = true
      skipOptions(/^-[IndPLsEa]$/)
    } else if (name === 'wsl') {
      i++
      skipOptions(/^(-d|-u|--distribution|--user|--cd)$/)
    } else break
  }
  if (i >= args.length) return
  // PowerShell 에서 따옴표로 시작하는 첫 단어는 & 없이는 실행이 아니라 값이다.
  if (dialect === 'ps' && i === 0 && !cmd.invoked && first?.startsQuoted) return

  let head = args[i]
  args = args.slice(i + 1)
  const alias = ctx.aliases.get(head.v.toLowerCase())
  if (alias !== undefined) {
    const [h = '', ...rest] = alias.split(/\s+/).filter(Boolean)
    args = [...rest.map(v => ({ v, dyn: false })), ...args]
    head = { v: h, dyn: false }
  }
  const name = baseName(head.v)

  if (head.dyn && (name.includes('$') || name.includes('%') || name === '')) {
    if (args.some(a => RISKY_WORD.test(a.v))) ask(ctx)
    return
  }

  const values = args.map(a => a.v)

  switch (name) {
    case 'git':
      return git(args, ctx, dialect, viaXargs)
    case 'git-push':
    case 'git-send-pack':
      return deny(ctx)
    case 'gh':
      return gh(args, ctx, viaXargs)
    case 'hub':
      if (/^(pull-request|create)$/.test(values[0] ?? '') || (values[0] === 'release' && values[1] === 'create')) return deny(ctx)
      if (values[0] === 'api' || values[0] === 'issue') return gh(args, ctx, viaXargs)
      return git(args, ctx, dialect, viaXargs)
    case 'glab':
      return glab(args, ctx)
    case 'curl':
      curl(args, ctx)
      if (dialect === 'ps') webRequest(args, ctx)
      return
    case 'wget':
      wget(args, ctx)
      if (dialect === 'ps') webRequest(args, ctx)
      return
    case 'invoke-restmethod':
    case 'invoke-webrequest':
    case 'irm':
    case 'iwr':
      return webRequest(args, ctx)
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun': {
      const positional: string[] = []
      for (let k = 0; k < values.length && positional.length < 4; k++) {
        if (/^(--registry|--prefix|--cwd|--filter|--workspace|--tag|--access|--otp|-C|-w|-F)$/.test(values[k])) k++
        else if (!values[k].startsWith('-')) positional.push(values[k])
      }
      const [a, b, c] = positional
      if (a === 'publish' || (name === 'yarn' && (a === 'npm' ? b === 'publish' : a === 'workspace' && c === 'publish'))) deny(ctx)
      else if (/^(exec|x|dlx)$/.test(a ?? '')) inline(args.slice(values.indexOf(a) + 1).filter(x => x.v !== '--'), dialect, ctx)
      return
    }
    case 'bash':
    case 'sh':
    case 'zsh':
    case 'dash':
    case 'ksh':
    case 'fish': {
      for (let k = 0; k < values.length; k++) {
        if (/^-[a-z]*c[a-z]*$/i.test(values[k])) {
          let j = k + 1
          while (values[j]?.startsWith('-')) j++
          if (args[j]) inline([args[j]], 'bash', ctx)
          return
        }
        if (values[k] === '-o' || values[k] === '-O') k++
        else if (!values[k].startsWith('-')) {
          if (args[k].dyn && ctx.trace) ask(ctx) // bash <(…)
          return
        }
      }
      return fromStdin(cmd, 'bash', ctx)
    }
    case 'pwsh':
    case 'powershell':
      return powershell(cmd, args, ctx)
    case 'cmd': {
      const k = values.findIndex(v => /^\/{1,2}[ckr]$/i.test(v))
      if (k >= 0) inline(args.slice(k + 1), 'cmd', ctx)
      else if (cmd.stdin.length || cmd.from) fromStdin(cmd, 'cmd', ctx)
      return
    }
    case 'trap':
      if (args[0]) inline([args[0]], 'bash', ctx)
      return
    case 'eval':
      return inline(args, dialect, ctx)
    case 'iex':
    case 'invoke-expression': {
      const rest = args.filter(a => !/^-c(o(m(m(a(nd?)?)?)?)?)?$/i.test(a.v))
      if (rest.length) inline(rest, 'ps', ctx)
      else fromStdin(cmd, 'ps', ctx)
      return
    }
    case 'ssh': {
      let k = 0
      while (k < values.length && values[k].startsWith('-')) k += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(values[k]) ? 2 : 1
      if (args.length > k + 1) inline(args.slice(k + 1), 'bash', ctx)
      else if (cmd.stdin.length || cmd.from) fromStdin(cmd, 'bash', ctx)
      return
    }
    case 'start':
    case 'saps':
    case 'start-process':
      return startProcess(args, dialect, ctx)
    case 'export':
    case 'declare':
    case 'typeset':
    case 'local':
    case 'readonly':
      for (i = 0, args = [{ v: name, dyn: false }, ...args]; i < args.length; i++) assign()
      return
    case 'alias':
      for (const v of values) {
        const eq = v.indexOf('=')
        if (eq > 0) {
          ctx.aliases.set(v.slice(0, eq).toLowerCase(), v.slice(eq + 1))
          script(v.slice(eq + 1), dialect, ctx)
        }
      }
      return
    case 'set-alias':
    case 'new-alias':
    case 'sal':
    case 'nal': {
      const positional = values.filter(v => !v.startsWith('-'))
      if (positional.length >= 2) ctx.aliases.set(positional[0].toLowerCase(), positional[1])
      return
    }
    case 'find': {
      const k = values.findIndex(v => /^-(exec|execdir|ok)$/.test(v))
      if (k >= 0) inline(args.slice(k + 1), dialect, ctx)
      return
    }
    case 'python':
    case 'python3':
    case 'py':
    case 'node':
    case 'ruby':
    case 'perl': {
      // 다른 언어의 코드는 해석하지 않는다. 게시 명령 흔적이 있으면 묻는다.
      const k = values.findIndex(v => /^(-c|-e|--eval|-p|--print)$/.test(v))
      const code = k >= 0 ? (values[k + 1] ?? '') : values.length === 0 || values[0] === '-' ? cmd.stdin.join('\n') : ''
      if (/\bgit\b\W{0,12}\bpush\b|send-pack|api\.github\.com|\bgh\b\W{0,12}\b(pr|release|api|gist)\b/i.test(code)) ask(ctx)
      return
    }
  }
}

function git(args: Arg[], ctx: Ctx, dialect: Dialect, viaXargs: boolean): void {
  const aliases = new Map<string, string>()
  let k = 0
  for (; k < args.length; k++) {
    const v = args[k].v
    if (v === '-c' || v === '--config-env') {
      const m = /^alias\.([^=]+)=([\s\S]*)$/i.exec(args[k + 1]?.v ?? '')
      if (m) {
        aliases.set(m[1].toLowerCase(), m[2])
        if (args[k + 1].dyn) ask(ctx)
      }
      k++
    } else if (/^(-C|--git-dir|--work-tree|--namespace|--super-prefix|--exec-path)$/.test(v)) k++
    else if (!v.startsWith('-')) break
  }
  const sub = args[k]
  if (!sub) {
    if (viaXargs) ask(ctx)
    return
  }
  const rest = args.slice(k + 1)
  const name = sub.v.toLowerCase()
  if (/^(push|send-pack|http-push)$/.test(name)) return deny(ctx)
  if (sub.dyn) return ask(ctx)

  const alias = aliases.get(name)
  if (alias !== undefined) {
    if (++ctx.depth > MAX_REPARSE) return ask(ctx)
    if (alias.startsWith('!')) script(`${alias.slice(1)} ${rest.map(a => a.v).join(' ')}`, 'bash', ctx)
    else git([...alias.split(/\s+/).filter(Boolean).map(v => ({ v, dyn: false })), ...rest], ctx, dialect, viaXargs)
    ctx.depth--
    return
  }
  const first = rest.find(a => !a.v.startsWith('-'))?.v
  if ((name === 'subtree' || name === 'lfs') && rest.some(a => a.v === 'push')) return deny(ctx)
  if (name === 'svn' && first === 'dcommit') return deny(ctx)
  if (name === 'config') {
    const at = rest.findIndex(a => /^alias\./i.test(a.v))
    const value = at >= 0 ? rest[at + 1] : undefined
    if (value) script(value.v.startsWith('!') ? value.v.slice(1) : `git ${value.v}`, 'bash', ctx)
    return
  }
  if (name === 'submodule' && rest.some(a => a.v === 'foreach')) {
    const at = rest.findIndex(a => a.v === 'foreach')
    return inline(rest.slice(at + 1).filter(a => !/^--(recursive|quiet)$/.test(a.v)), 'bash', ctx)
  }
  if (name === 'bisect' && first === 'run') return inline(rest.slice(rest.findIndex(a => a.v === 'run') + 1), 'bash', ctx)
  if (name === 'rebase') {
    for (let j = 0; j < rest.length; j++) {
      if (rest[j].v === '-x' || rest[j].v === '--exec') {
        if (rest[j + 1]) inline([rest[++j]], 'bash', ctx)
      } else if (rest[j].v.startsWith('--exec=')) script(rest[j].v.slice(7), 'bash', ctx)
    }
  }
}

/** gh/glab api: 쓰기 호출인가. */
function apiWrite(args: Arg[], ctx: Ctx): void {
  let method: Arg | undefined
  let fields = false
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v
    const m = /^(?:-X=?|--method=)([\s\S]+)$/.exec(v)
    if (v === '-X' || v === '--method') method = args[++k]
    else if (m) method = { v: m[1], dyn: args[k].dyn }
    else if (/^(-[fF]|--(raw-)?field(=|$)|--input(=|$))/.test(v)) fields = true
    else if (args[k].dyn && /^\$/.test(v) && k > 0) ask(ctx)
  }
  if (method) {
    if (method.dyn) ask(ctx)
    else if (!/^(get|head)$/i.test(method.v)) deny(ctx)
  } else if (fields) deny(ctx)
}

/** gh 의 앞쪽 플래그를 건너뛴 [명령, 하위 명령]. */
function ghWords(args: Arg[]): { at: number; a: Arg | undefined; b: Arg | undefined } {
  const found: number[] = []
  for (let k = 0; k < args.length && found.length < 2; k++) {
    if (/^(-R|--repo|--hostname)$/.test(args[k].v)) k++
    else if (!args[k].v.startsWith('-')) found.push(k)
  }
  return { at: found[0] ?? args.length, a: args[found[0]], b: args[found[1]] }
}

function gh(args: Arg[], ctx: Ctx, viaXargs: boolean): void {
  const { at, a, b } = ghWords(args)
  if (!a) {
    if (viaXargs) ask(ctx)
    return
  }
  if (a.dyn) return ask(ctx)
  if (a.v === 'api') return apiWrite(args.slice(at + 1), ctx)
  const sub = b?.v ?? ''
  const pair = `${a.v} ${sub}`
  if (/^(pr (create|new|merge)|release (create|new)|repo (create|new|sync)|gist (create|new))$/.test(pair)) return deny(ctx)
  if (b?.dyn && /^(pr|release|repo|gist|issue)$/.test(a.v)) return ask(ctx)
  if (
    /^(issue (create|new|comment|close|reopen|edit|delete|transfer)|pr (comment|review|close|reopen|edit|ready|revert)|release (upload|edit|delete)|repo (fork|edit|delete|rename|archive)|gist (edit|delete)|workflow run|alias (set|import))$/.test(
      pair,
    )
  )
    ask(ctx)
}

function glab(args: Arg[], ctx: Ctx): void {
  const { at, a, b } = ghWords(args)
  if (!a) return
  if (a.dyn) return ask(ctx)
  if (a.v === 'api') return apiWrite(args.slice(at + 1), ctx)
  const pair = `${a.v} ${b?.v ?? ''}`
  if (/^(mr (create|new|merge|accept)|release create|repo (create|fork)|snippet create)$/.test(pair)) return deny(ctx)
  if (/^(issue (create|new|note|close)|mr (note|close|approve|update))$/.test(pair)) ask(ctx)
}

const GITHUB_API = /(^|\/\/|@)(api|uploads)\.github\.com(?![\w.-])/i

/** 대상이 GitHub API 인가. 'maybe' = 주소가 변수라 알 수 없고 명령에 흔적이 있다. */
function target(args: Arg[], ctx: Ctx): 'yes' | 'maybe' | 'no' {
  if (args.some(a => GITHUB_API.test(a.v))) return 'yes'
  return ctx.trace && args.some(a => a.dyn && /^\$|^["']?https?:\/\/\$/.test(a.v)) ? 'maybe' : 'no'
}

function write(to: 'yes' | 'maybe' | 'no', method: Arg | undefined, body: boolean, ctx: Ctx): void {
  if (to === 'no') return
  if (method?.dyn) return ask(ctx)
  const writes = method ? !/^(get|head|options)$/i.test(method.v) : body
  if (!writes) return
  if (to === 'yes') deny(ctx)
  else ask(ctx)
}

function curl(args: Arg[], ctx: Ctx): void {
  let method: Arg | undefined
  let body = false
  let get = false
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v
    if (v.startsWith('--')) {
      if (v === '--request') method = args[++k]
      else if (v.startsWith('--request=')) method = { v: v.slice(10), dyn: args[k].dyn }
      else if (/^--(data|data-raw|data-binary|data-urlencode|data-ascii|form|form-string|json|upload-file)(=|$)/.test(v)) body = true
      else if (v === '--get') get = true
    } else if (v.startsWith('-')) {
      // -sSXPOST 처럼 묶어 쓴 짧은 플래그: 값을 받는 글자가 나오면 뒤가 그 값이다.
      for (let j = 1; j < v.length; j++) {
        const f = v[j]
        if (f === 'G') get = true
        if (!'XdFTHouAbcCeEKmPQrtwxyYz'.includes(f)) continue
        const attached = v.slice(j + 1)
        const value = attached ? { v: attached, dyn: args[k].dyn } : args[++k]
        if (f === 'X') method = value
        else if (f === 'd' || f === 'F' || f === 'T') body = true
        break
      }
    }
  }
  write(target(args, ctx), method, body && !get, ctx)
}

function wget(args: Arg[], ctx: Ctx): void {
  let method: Arg | undefined
  let body = false
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v
    if (v === '--method') method = args[++k]
    else if (v.startsWith('--method=')) method = { v: v.slice(9), dyn: args[k].dyn }
    else if (/^--(post-data|post-file|body-data|body-file)(=|$)/.test(v)) body = true
  }
  write(target(args, ctx), method, body, ctx)
}

function webRequest(args: Arg[], ctx: Ctx): void {
  let method: Arg | undefined
  let body = false
  let splat = false
  for (let k = 0; k < args.length; k++) {
    const m = /^-([A-Za-z]+)(?::([\s\S]*))?$/.exec(args[k].v)
    if (!m) {
      if (args[k].v.startsWith('@')) splat = true
      continue
    }
    const flag = m[1].toLowerCase()
    if (flag.length >= 2 && ('method'.startsWith(flag) || 'custommethod'.startsWith(flag))) {
      method = m[2] ? { v: m[2], dyn: args[k].dyn } : args[++k]
    } else if ((flag.length >= 2 && ('body'.startsWith(flag) || 'infile'.startsWith(flag))) || flag === 'form') body = true
  }
  if (splat && ctx.trace) ask(ctx)
  write(target(args, ctx), method, body, ctx)
}

function powershell(cmd: Cmd, args: Arg[], ctx: Ctx): void {
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v
    const m = /^(?:-|--|\/)([A-Za-z]+)$/.exec(v)
    if (!m) {
      if (v === '-') break
      if (/\.ps1$/i.test(v)) return // 스크립트 파일은 보지 않는다.
      return inline(args.slice(k), 'ps', ctx)
    }
    const flag = m[1].toLowerCase()
    if ('encodedcommand'.startsWith(flag) || flag === 'ec') {
      const b64 = args[k + 1]
      if (!b64 || b64.dyn || !/^[A-Za-z0-9+/]+=*$/.test(b64.v)) return ask(ctx)
      return script(Buffer.from(b64.v, 'base64').toString('utf16le'), 'ps', ctx)
    }
    if ('command'.startsWith(flag) || flag === 'cwa' || flag === 'commandwithargs') {
      if (args[k + 1]?.v === '-') break
      return inline(args.slice(k + 1), 'ps', ctx)
    }
    if ('file'.startsWith(flag)) return
    if (/^(ex|ep|executionpolicy|exec.*|w|win.*|v|version|wd|wo.*|inp.*|o|of|out.*|config.*|settings.*)$/.test(flag)) k++
  }
  fromStdin(cmd, 'ps', ctx)
}

function startProcess(args: Arg[], dialect: Dialect, ctx: Ctx): void {
  if (dialect !== 'ps') {
    // cmd 의 start "제목" /b prog … / macOS 의 start 류
    const rest = args.filter(a => a.v !== '' && !/^\/\w+$/.test(a.v))
    return inline(rest, dialect, ctx)
  }
  let file: Arg | undefined
  const list: Arg[] = []
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v.toLowerCase()
    if (v.startsWith('-fi') || v === '-path') file = args[++k]
    else if (v.startsWith('-arg') || v === '-args') {
      while (args[k + 1] && !args[k + 1].v.startsWith('-')) list.push(args[++k])
    } else if (/^-(workingdirectory|verb|windowstyle|redirect\w+|credential)$/.test(v)) k++
    else if (!v.startsWith('-')) {
      if (!file) file = args[k]
      else list.push(args[k])
    }
  }
  if (!file) return
  const words = list.flatMap(a => a.v.split(/[,\s]+/).filter(Boolean).map(v => ({ v, dyn: a.dyn })))
  inline([file, ...words], 'ps', ctx)
}

/** PowerShell 이 문자열을 코드로 바꿔 실행하는 .NET 호출. 명령 이름 자리에 오지 않아 위 해석으로는 보이지 않는다. */
const PS_DYNAMIC = /scriptblock\s*\]\s*::\s*create|\.\s*(?:invokescript|newscriptblock|addscript)\s*\(/i

export function judge(text: string, dialect: Dialect = 'bash'): Verdict {
  if (text.length > MAX_LENGTH) return { decision: 'ask' }
  const ctx: Ctx = { level: 0, work: 0, depth: 0, vars: new Map(), aliases: new Map(), trace: TRACE.test(text) }
  try {
    script(text, dialect, ctx)
    if (dialect === 'ps' && ctx.trace && PS_DYNAMIC.test(text)) ask(ctx)
  } catch (err) {
    // 너무 깊거나 큰 입력(또는 읽기 실패)은 판정할 수 없으므로 사용자에게 묻는다.
    if (!(err instanceof TooComplex) && !(err instanceof RangeError)) throw err
    ask(ctx)
  }
  return ctx.level === 2 ? { decision: 'deny' } : ctx.level === 1 ? { decision: 'ask' } : null
}
