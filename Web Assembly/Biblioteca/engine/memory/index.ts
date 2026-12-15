export { HeapManager, sanitizeHeapAlignment } from './heap-manager';
export type { HeapInfo, HeapAllocOptions } from './heap-manager';
export {
  ERROR_ACCESS_DENIED,
  ERROR_INVALID_HANDLE,
  ERROR_NOT_ENOUGH_MEMORY,
  ERROR_INVALID_PARAMETER,
  HEAP_ZERO_MEMORY,
  HEAP_REALLOC_IN_PLACE_ONLY,
  HEAP_GROWABLE_FIRST_RESERVE,
  HEAP_PROCESS_FIRST_RESERVE,
  HEAP_MAX_SEGMENT_RESERVE,
  HEAP_MAX_SINGLE_ALLOCATION,
  HEAP_MIN_ALIGNMENT,
} from './heap-manager';
export {
  buildProcessStructures,
  writeProcessHeap,
  readProcessHeapHandle,
  detectProcessArch,
  resolveProcessArch,
  DEFAULT_PROCESS_LAYOUT,
  PROCESS_ID,
  THREAD_ID,
} from './process-structures';
export type { ProcessMemoryLayout, ProcessStructuresInfo, BuildProcessStructuresOptions, ProcessArch } from './process-structures';
