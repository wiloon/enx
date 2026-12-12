// A promise settled by hand, for tests that control when an answer arrives.
export const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return { promise, resolve }
}
