import { notifyAppUpdated } from './sendingChunks'
import { APP_UPDATED, loadCriticalChunk } from './staleChunkReload'

const loadActions = () => import('../stores/mailSettingsActions')

// Guard the lazy boundary: a click made by one account must never start an
// action under a different account while its chunk is loading.
//
// A save is a write: in a tab older than the current deploy its chunk may be
// gone, and the stale-chunk reload would throw away what was being saved.
// It says so instead, leaves the edit on screen and resolves to null (not
// saved). Loads keep the reload, which only refreshes a view.
export async function invokeMailSettings(store, name, args, load = loadActions) {
  const owner = store.composeOwnerSub
  const generation = store.composeGeneration
  let mailSettingsActions
  try {
    ;({ mailSettingsActions } = await (name.startsWith('save') ? loadCriticalChunk(load) : load()))
  } catch (error) {
    if (error.code !== APP_UPDATED) throw error
    notifyAppUpdated(store, 'Cookie was updated, so this was not saved. Reload and save it again.')
    return null
  }
  if (owner !== store.composeOwnerSub || generation !== store.composeGeneration) return null
  return mailSettingsActions[name].apply(store, args)
}
