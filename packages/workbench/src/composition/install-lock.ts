// SPDX-License-Identifier: Apache-2.0
/** The seed repository is shared by all distros on this origin. Keep its
 * historical lock name so profile switches cannot invalidate a seed approval
 * between verification and publication, even with delayed change events. */
export const INSTALL_LOCK = 'tano.seed.v1.repository';
