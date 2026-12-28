#!/usr/bin/env bun
/** SessionStart: tell the user (and Claude) about a newer version. Prints nothing when there is none. */
import { checkForUpdate, updateHowTo, updateLine } from '../../../core/src/update.ts'
import { detectLang } from '../../../core/src/channel.ts'

const state = await checkForUpdate('claude')
if (state) {
  const line = updateLine(state, 'claude', detectLang(process.env.AI_TALK_LANG))
  console.log(
    JSON.stringify({
      systemMessage: line,
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `ai-talk already showed the user: "${line}" Do not bring it up yourself. ${updateHowTo('claude')}`,
      },
    }),
  )
}
