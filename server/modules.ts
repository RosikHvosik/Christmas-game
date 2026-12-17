import { createPlayablePackSource, registerContent } from './content/index.js'
import { allowedActions, judging, reduceGame } from './game/reducer.js'
import { createLiveModule } from './live/index.js'
import type { AppModules } from './main.js'
import { createSessionServices } from './sessions/index.js'

export function createGameModules(): AppModules {
  return {
    content: registerContent,
    createPackSource: createPlayablePackSource,
    sessions: createSessionServices().sessions,
    live: createLiveModule({ reduce: reduceGame, allowedActions, judging }),
  }
}
