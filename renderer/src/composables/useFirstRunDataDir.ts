// ====
// FirstRunDataDirModal — asks where the profile should live, once.
//
// The installer installs the app; the app asks where data goes. An NSIS
// custom page cannot validate a path, cannot offer to keep an existing
// profile, and cannot be tested without building an installer, so the
// prompt lives here instead.
//
// Dismissing without choosing accepts the default. That is deliberate:
// a user who does not care should never be blocked by a dialog, and the
// default is a working location.
// ====
import { onMounted, ref } from 'vue'
import { useElectronAPI } from '../composables/useElectronAPI'

const visible = ref(false)
const currentDir = ref('')
const busy = ref(false)
const error = ref('')

export function useFirstRunDataDir() {
  const api = useElectronAPI()

  onMounted(async () => {
    try {
      const firstRun = await api.dataDirIsFirstRun()
      if (!firstRun) return
      currentDir.value = (await api.dataDirGet()) ?? ''
      visible.value = true
    } catch {
      // A failed probe must never block startup.
    }
  })

  async function acceptDefault() {
    if (busy.value) return
    busy.value = true
    try {
      await api.dataDirAcceptDefault()
      visible.value = false
    } catch (err) {
      error.value = String(err)
    } finally {
      busy.value = false
    }
  }

  async function chooseFolder() {
    if (busy.value) return
    busy.value = true
    error.value = ''
    try {
      const result = await api.dataDirChoose()
      if (!result?.ok || !result.path) return
      const moved = await api.dataDirRelocate(result.path)
      if (moved?.ok) {
        visible.value = false
      } else {
        error.value = moved?.error || 'Could not use that folder.'
      }
    } catch (err) {
      error.value = String(err)
    } finally {
      busy.value = false
    }
  }

  return { visible, currentDir, busy, error, acceptDefault, chooseFolder }
}
