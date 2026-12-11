const CONTEXT_EVENT = 'tj-backtesting-context'
const CLEAR_EVENT = 'tj-backtesting-clear'
const listeners = new Set()
let latestContext = null

function notifyListeners() {
  listeners.forEach((listener) => listener())
}

function dispatch(name, detail) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(name, detail === undefined ? undefined : { detail }))
  }
}

export function getLatestBacktestingContext() {
  return latestContext
}

export function subscribeToBacktestingContext(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function publishBacktestingContext(context) {
  latestContext = context
  notifyListeners()
  dispatch(CONTEXT_EVENT, context)
}

export function clearBacktestingContext() {
  latestContext = null
  notifyListeners()
  dispatch(CLEAR_EVENT)
}
