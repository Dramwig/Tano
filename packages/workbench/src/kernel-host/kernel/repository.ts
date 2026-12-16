// SPDX-License-Identifier: Apache-2.0
import { createKernelRepository as createRepository } from '@tano.page/kernel/dom';
import { createApplicationStorage } from '../../platform/application-storage';

export const createKernelRepository = () => createRepository(createApplicationStorage());
