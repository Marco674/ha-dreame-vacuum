import type { API } from 'homebridge';
import { PLATFORM_NAME } from './settings';
import { DreameVacuumPlatform } from './platform';

export = (api: API): void => {
  api.registerPlatform(PLATFORM_NAME, DreameVacuumPlatform);
};
