/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/

/** One host-served endpoint a protocol claim binds. */
export type HostProtocolEndpoint = {
  method: string
  path: string
  operation?: 'task-status' | 'download-image' | 'image-headers'
  /** Access required by the endpoint when called from outside the dashboard. */
  access?: 'api-key' | 'signed-url'
  /**
   * Whether this endpoint is the mode-bearing create call. `supports` gates the
   * accepted request forms of the create endpoint only; retrieval of an already
   * created resource is always available and never declared.
   */
  modeBearing?: boolean
}

/**
 * The endpoints each host protocol serves, mirroring `hostProtocols` in
 * `pluginkit/routing.go`. The gateway derives paths from the protocol name
 * declared in the plugin's `meta.protocols`.
 * Colon path params are written in `{brace}` form to match the public docs.
 */
export const HOST_PROTOCOL_ENDPOINTS: Record<string, HostProtocolEndpoint[]> = {
  openai_responses: [
    { method: 'POST', path: '/v1/responses', modeBearing: true },
    { method: 'GET', path: '/v1/responses/{response_id}' },
  ],
  openai_video: [
    { method: 'POST', path: '/v1/videos', modeBearing: true },
    { method: 'GET', path: '/v1/videos/{task_id}' },
    { method: 'GET', path: '/v1/videos/{task_id}/content' },
  ],
  // Synchronous: the create call itself returns the rendered image response,
  // so there is no retrieve endpoint and no mode-bearing create.
  openai_image: [
    { method: 'POST', path: '/v1/images/generations' },
    { method: 'POST', path: '/v1/images/edits' },
  ],
  image_tasks: [
    { method: 'POST', path: '/v1/images/tasks', access: 'api-key' },
    {
      method: 'GET',
      path: '/v1/images/tasks/{task_id}',
      operation: 'task-status',
      access: 'api-key',
    },
    {
      method: 'GET',
      path: '/v1/images/tasks/{task_id}/content/{index}',
      operation: 'download-image',
      access: 'signed-url',
    },
    {
      method: 'HEAD',
      path: '/v1/images/tasks/{task_id}/content/{index}',
      operation: 'image-headers',
      access: 'signed-url',
    },
  ],
}
