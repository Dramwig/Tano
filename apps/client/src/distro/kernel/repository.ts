// SPDX-License-Identifier: Apache-2.0
import { createKernelRepository as createRepository } from '@tano/kernel/dom';
import { pluginApplicationStorage } from '@tano/workbench/plugins/packages';

export const createKernelRepository = () => createRepository(pluginApplicationStorage());
