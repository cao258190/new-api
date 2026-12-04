/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/

/**
 * The status of an accepted task could not be read. The task itself may still
 * run and be charged, so callers keep its ID and check again instead of
 * recording a failure.
 */
export class ImageTaskPollError extends Error {
  readonly taskId: string

  constructor(taskId: string, cause: unknown) {
    super('The image task status could not be checked', { cause })
    this.name = 'ImageTaskPollError'
    this.taskId = taskId
  }
}
