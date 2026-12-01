/** The file the upload hint hands to the import page: kept in memory only, never stored. */
let handed: File | null = null

export function handOver(file: File): void {
  handed = file
}

/** The handed-over file, once; later calls get null until the next hand-over. */
export function takeHandedOver(): File | null {
  const file = handed
  handed = null
  return file
}
