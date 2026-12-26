/** A test value that lists only the fields the code under test reads; the ones it lists are type-checked. */
export type Fixture<T> = T extends (infer U)[]
  ? Fixture<U>[]
  : T extends object
    ? { [K in keyof T]?: Fixture<T[K]> | undefined }
    : T;
export const fixture = <T>(value: NoInfer<Fixture<T>>): T => value as T;
