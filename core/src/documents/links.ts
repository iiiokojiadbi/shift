import { documentFile, isInside, normalize } from '../paths'
export function linkablePath(path: string, shadow = false) {
  return isInside(path) && normalize(path) === path && documentFile(path, shadow) && !/[\\:\0\r\n`]/.test(path)
}
