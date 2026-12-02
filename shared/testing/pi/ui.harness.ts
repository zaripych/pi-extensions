import { EventEmitter, once } from 'node:events'
import {
  initTheme,
  type ExtensionAPI,
  type ExtensionUIContext,
  type ThemeColor,
} from '@earendil-works/pi-coding-agent'
import { fromPartial } from '@total-typescript/shoehorn'
import { vi } from 'vitest'
import { configureDependencies } from 'foundation/testing/harness/configureDependencies'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { setupMockObservation } from 'foundation/testing/harness/observation/setupMockObservation'

type Notification = {
  message: string
  level?: 'info' | 'warning' | 'error'
}

type SelectResponder = (title: string, options: string[]) => string | undefined
type StatusUpdate = { key: string; status: string | undefined }

/** Types derived from pi's own custom-component factory signature. */
type CustomFactory = Parameters<ExtensionUIContext['custom']>[0]
type CustomFactoryArgs = Parameters<CustomFactory>
type CustomTui = CustomFactoryArgs[0]
type CustomTheme = CustomFactoryArgs[1]
type CustomKeybindings = CustomFactoryArgs[2]
type CustomDone = CustomFactoryArgs[3]
type CustomComponent = Awaited<ReturnType<CustomFactory>>

type ActiveCustom = {
  component: CustomComponent
  fail: (error: unknown) => void
}

const defaultTestDeps: {
  respondToSelect: SelectResponder
  respondToConfirm: () => boolean
} = {
  respondToSelect: () => undefined,
  respondToConfirm: () => false,
}

// pi-tui components read the global theme; pi initializes it at startup and
// so does the harness, lazily before the first ui.custom component.
let themeInitialized = false
const ensureTheme = () => {
  if (!themeInitialized) {
    initTheme()
    themeInitialized = true
  }
}

export const setupPiUi = configureHarnesses(
  { inferTypesFrom: { defaultDeps: defaultTestDeps } },
  async (userDeps) => configureDependencies({ userDeps }, defaultTestDeps),
  setupMockObservation,
  async (userDeps) => {
    const { respondToSelect, respondToConfirm } = userDeps
    const registerMessageRenderer: ExtensionAPI['registerMessageRenderer'] =
      () => {}
    const notifications: Notification[] = []
    const selectPrompts: { title: string; options: string[] }[] = []
    const notify: ExtensionUIContext['notify'] = (message, level) => {
      notifications.push({ message, level })
    }

    const statuses: StatusUpdate[] = []
    const setStatus: ExtensionUIContext['setStatus'] = (key, status) => {
      statuses.push({ key, status })
    }

    const select: ExtensionUIContext['select'] = async (title, options) => {
      selectPrompts.push({ title, options })
      return respondToSelect(title, options)
    }

    const confirmPrompts: { title: string; message: string }[] = []
    const confirm: ExtensionUIContext['confirm'] = async (title, message) => {
      confirmPrompts.push({ title, message })
      return respondToConfirm()
    }

    let renderRequested = false
    const requestRender = () => {
      if (renderRequested) return
      renderRequested = true
      queueMicrotask(() => {
        renderRequested = false
        if (activeCustom === undefined) return
        try {
          render()
        } catch (error) {
          activeCustom?.fail(error)
        }
      })
    }
    const stubTui = fromPartial<CustomTui>({ requestRender })
    const stubTheme = fromPartial<CustomTheme>({
      fg: (_color: ThemeColor, text: string) => text,
      bg: (_color: string, text: string) => text,
      bold: (text: string) => text,
    })
    const stubKeybindings = fromPartial<CustomKeybindings>({})
    let activeCustom: ActiveCustom | undefined

    const customImpl = async (factory: CustomFactory): Promise<unknown> => {
      ensureTheme()
      const events = new EventEmitter<{ done: [] }>()

      let component: CustomComponent | undefined
      let closed = false
      let outcome: unknown

      const close = () => {
        closed = true
        activeCustom = undefined
        requestRender()
        try {
          component?.dispose?.()
        } catch {
          // Pi ignores component disposal errors when closing custom UI.
        }
      }

      const done: CustomDone = (result) => {
        if (closed) return
        outcome = result
        close()
        events.emit('done')
      }

      const fail = (error: unknown) => {
        if (closed) return
        close()
        events.emit('error', error)
      }

      void Promise.resolve()
        .then(() => factory(stubTui, stubTheme, stubKeybindings, done))
        .then((created) => {
          if (closed) return
          component = created
          activeCustom = { component, fail }
          requestRender()
        })
        .catch(fail)

      await once(events, 'done')

      return outcome
    }
    // the resolved value is exactly what the factory's typed done callback
    // received, so the unknown-to-T rebrand is safe at runtime
    const custom: ExtensionUIContext['custom'] = fromPartial(customImpl)

    const render = userDeps.observeMock(
      vi
        .fn(() => {
          if (activeCustom === undefined) {
            throw new Error('no active ui.custom component')
          }
          return activeCustom.component.render(100).join('\n')
        })
        .mockName('render')
    )

    const waitForTextToAppear = (params: { text: string }) =>
      userDeps.waitForMock({
        mock: render,
        result: ({ result, numberOfCalls }) =>
          activeCustom !== undefined &&
          numberOfCalls === render.mock.calls.length &&
          result.includes(params.text) &&
          result,
      })

    const pressKey = (key: string): void => {
      if (activeCustom === undefined) {
        throw new Error('no active ui.custom component')
      }
      activeCustom.component.handleInput?.(key)
      requestRender()
    }

    const ui = fromPartial<ExtensionUIContext>({
      notify,
      select,
      confirm,
      custom,
      setStatus,
    })

    return {
      ui,
      registerMessageRenderer,
      notifications,
      statuses,
      selectPrompts,
      confirmPrompts,
      waitForTextToAppear,
      pressKey,
      [Symbol.asyncDispose]: () => {
        activeCustom?.fail(new Error('UI harness disposed'))
      },
    }
  }
)
