/** MIoT mappings taken from the Tasshack/dreame-vacuum integration (dreame/types.py). */
export const PROP = {
  STATE: { siid: 2, piid: 1 },
  ERROR: { siid: 2, piid: 2 },
  BATTERY_LEVEL: { siid: 3, piid: 1 },
  CHARGING_STATUS: { siid: 3, piid: 2 },
  STATUS: { siid: 4, piid: 1 },
  CLEANING_TIME: { siid: 4, piid: 2 },
  CLEANED_AREA: { siid: 4, piid: 3 },
  SUCTION_LEVEL: { siid: 4, piid: 4 },
  WATER_VOLUME: { siid: 4, piid: 5 },
  TASK_STATUS: { siid: 4, piid: 7 },
  CLEANING_PROPERTIES: { siid: 4, piid: 10 },
  CLEANING_MODE: { siid: 4, piid: 23 },
  SELF_WASH_BASE_STATUS: { siid: 4, piid: 25 },
  DUST_COLLECTION: { siid: 15, piid: 3 },
  AUTO_EMPTY_STATUS: { siid: 15, piid: 5 },
  WETNESS_LEVEL: { siid: 28, piid: 1 },
  ONBOARD_WETNESS_LEVEL: { siid: 4, piid: 105 },
  WASHBOARD_CLEANING_STATUS: { siid: 27, piid: 27 },
  MAIN_BRUSH_LEFT: { siid: 9, piid: 2 },
  SIDE_BRUSH_LEFT: { siid: 10, piid: 2 },
  FILTER_LEFT: { siid: 11, piid: 1 },
  MOP_PAD_LEFT: { siid: 18, piid: 1 },
} as const;

export type PropName = keyof typeof PROP;

export const ACTION = {
  START: { siid: 2, aiid: 1 },
  PAUSE: { siid: 2, aiid: 2 },
  CHARGE: { siid: 3, aiid: 1 },
  START_CUSTOM: { siid: 4, aiid: 1 },
  STOP: { siid: 4, aiid: 2 },
  CLEAR_WARNING: { siid: 4, aiid: 3 },
  LOCATE: { siid: 7, aiid: 1 },
  RESET_MAIN_BRUSH: { siid: 9, aiid: 1 },
  RESET_SIDE_BRUSH: { siid: 10, aiid: 1 },
  RESET_FILTER: { siid: 11, aiid: 1 },
  RESET_MOP_PAD: { siid: 18, aiid: 1 },
  START_AUTO_EMPTY: { siid: 15, aiid: 1 },
  START_WASHING: { siid: 4, aiid: 4 },
} as const;

export type ActionName = keyof typeof ACTION;

export enum ChargingStatus {
  CHARGING = 1,
  NOT_CHARGING = 2,
  CHARGING_COMPLETED = 3,
  RETURN_TO_CHARGE = 5,
}

export enum Status {
  IDLE = 0,
  PAUSED = 1,
  CLEANING = 2,
  BACK_HOME = 3,
  PARTIAL_CLEANING = 4,
  CHARGING = 6,
  ERROR = 12,
  SLEEPING = 14,
  STANDBY = 17,
  SEGMENT_CLEANING = 18,
  ZONE_CLEANING = 19,
  SPOT_CLEANING = 20,
  FAST_MAPPING = 21,
}

/** Task statuses that mean "a task exists but is paused". */
export const PAUSED_TASK_STATUSES = new Set([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 23, 24, 31, 32, 33, 35, 42, 44]);
/** Task statuses that mean "returning to dock, paused". */
export const DOCKING_PAUSED_TASK_STATUSES = new Set([11, 16]);

export const SUCTION_LEVELS = ['Silencieux', 'Standard', 'Intense', 'Max'];

/** Dreame cleaning modes (DreameVacuumCleaningMode). */
export enum CleaningMode {
  SWEEPING = 0,
  MOPPING = 1,
  SWEEPING_AND_MOPPING = 2,
  MOPPING_AFTER_SWEEPING = 3,
}

export const CLEANING_MODE_NAMES: Record<CleaningMode, string> = {
  [CleaningMode.SWEEPING]: 'Aspiration',
  [CleaningMode.MOPPING]: 'Serpillière',
  [CleaningMode.SWEEPING_AND_MOPPING]: 'Aspiration + serpillière',
  [CleaningMode.MOPPING_AFTER_SWEEPING]: 'Serpillière après aspiration',
};

/** A few common error codes (DreameVacuumErrorCode). */
export const ERROR_NAMES: Record<number, string> = {
  1: 'Roues suspendues', 2: 'Capteur de vide', 3: 'Pare-chocs bloqué', 4: 'Geste', 5: 'Pare-chocs bloqué (répété)',
  6: 'Roues suspendues (répété)', 7: 'Capteur optique', 8: 'Pas de bac à poussière', 9: 'Pas de réservoir',
  10: 'Bac à poussière plein', 11: 'Brosse principale bloquée', 12: 'Brosse latérale bloquée', 13: 'Filtre bloqué',
  14: 'Capteur magnétique', 15: 'Roue bloquée', 16: 'Batterie faible', 17: 'Erreur de charge', 18: 'Batterie',
  19: 'Erreur du capteur mural', 20: 'Robot incliné', 21: 'Erreur de la brosse latérale', 22: 'Erreur du ventilateur',
  23: 'Station hors tension', 24: 'Capteur optique', 25: 'Laser bloqué', 26: 'Erreur de charge',
  27: 'Erreur de la station', 28: 'Zone interdite', 29: 'Mur virtuel', 30: 'Robot bloqué',
  47: 'Réservoir d\'eau propre vide', 48: 'Réservoir d\'eau sale plein', 49: 'Bac de lavage plein',
  68: 'Serpillière à remplacer', 101: 'Sac à poussière plein',
};

/** Task status of the base station cleaning (DreameVacuumTaskStatus.STATION_CLEANING). */
export const TASK_STATION_CLEANING = 27;
