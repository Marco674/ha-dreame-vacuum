'use strict';
/* Server side of the plugin settings UI (spawned by Homebridge UI while the settings window is open). */
const path = require('node:path');

const dist = (name) => require(path.join(__dirname, '..', 'dist', name));

const logger = {
  info: (...a) => console.log('[DreameRobotVacuum UI]', ...a),
  warn: (...a) => console.warn('[DreameRobotVacuum UI]', ...a),
  error: (...a) => console.error('[DreameRobotVacuum UI]', ...a),
  debug: () => undefined,
};

const mopState = (device) => ({
  wetness: device.wetnessLevel,
  area: device.selfCleanArea,
  selfWash: device.hasSelfWashBase,
  docked: device.isDocked,
  stationCleaning: device.stationCleaning,
  autoEmpty: device.hasAutoEmptyBase,
  autoEmptying: device.autoEmptying,
  mopWashing: device.mopWashing,
});

const withTimeout = (promise, ms, message) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms))]);

(async () => {
  const { HomebridgePluginUiServer, RequestError } = await import('@homebridge/plugin-ui-utils');
  const { discoverDevices, createTransport, fetchMaps } = dist('connect.js');
  const { DreameVacuumDevice } = dist('device.js');

  class UiServer extends HomebridgePluginUiServer {
    constructor() {
      super();
      this.onRequest('/discover', (payload) => this.discover(payload));
      this.onRequest('/test', (payload) => this.test(payload));
      this.onRequest('/maps', (payload) => this.maps(payload));
      this.onRequest('/mop', (payload) => this.mop(payload));
      this.onRequest('/station', (payload) => this.station(payload));
      this.ready();
    }

    async discover(payload) {
      try {
        const devices = await withTimeout(discoverDevices(logger, payload || {}), 45000, 'Le cloud ne répond pas (délai dépassé)');
        return { devices };
      } catch (err) {
        throw new RequestError(err.message || String(err), { step: 'discover' });
      }
    }

    async maps(payload) {
      try {
        const maps = await withTimeout(fetchMaps(logger, payload || {}), 60000, 'Le cloud ne répond pas (délai dépassé)');
        return { maps };
      } catch (err) {
        throw new RequestError(err.message || String(err), { step: 'maps' });
      }
    }

    /** Station commands: clean the base (start / stop), empty the dust bin, wash the mop pads. */
    async station(payload) {
      let transport;
      try {
        const { device: cfg = {}, action } = payload || {};
        const created = await withTimeout(createTransport(logger, cfg), 45000, 'Connexion impossible (délai dépassé)');
        transport = created.transport;
        const device = new DreameVacuumDevice(logger, cfg.name || 'Aspirateur', transport, 60000);
        await withTimeout(device.fetchState(), 15000, "L'aspirateur ne répond pas (délai dépassé)");
        const commands = {
          stop: () => device.stopStationCleaning(),
          start: () => device.startStationCleaning(),
          empty: () => device.startAutoEmpty(),
          wash: () => device.startMopWashing(),
        };
        const run = commands[action];
        if (!run) {
          throw new Error(`Action inconnue : ${action}`);
        }
        await withTimeout(run(), 15000, 'Commande : délai dépassé');
        await new Promise((r) => setTimeout(r, 2000));
        await device.fetchState();
        return mopState(device);
      } catch (err) {
        throw new RequestError(err.message || String(err), { step: 'station' });
      } finally {
        if (transport) {
          transport.close();
        }
      }
    }

    /** Reads (and optionally changes) the mop humidity and washing frequency of the robot. */
    async mop(payload) {
      let transport;
      try {
        const { device: cfg = {}, wetness, area } = payload || {};
        const created = await withTimeout(createTransport(logger, cfg), 45000, 'Connexion impossible (délai dépassé)');
        transport = created.transport;
        const device = new DreameVacuumDevice(logger, cfg.name || 'Aspirateur', transport, 60000);
        await withTimeout(device.fetchState(), 15000, "L'aspirateur ne répond pas (délai dépassé)");
        if (area !== undefined && area !== null && area !== '') {
          await withTimeout(device.setSelfCleanArea(Number(area)), 15000, 'Réglage de la fréquence : délai dépassé');
          await device.fetchState();
        }
        if (wetness !== undefined && wetness !== null && wetness !== '') {
          await withTimeout(device.setWetnessLevel(Number(wetness)), 15000, "Réglage de l'humidité : délai dépassé");
          await device.fetchState();
        }
        return mopState(device);
      } catch (err) {
        throw new RequestError(err.message || String(err), { step: 'mop' });
      } finally {
        if (transport) {
          transport.close();
        }
      }
    }

    async test(payload) {
      let transport;
      try {
        const cfg = payload || {};
        const created = await withTimeout(createTransport(logger, cfg), 45000, 'Connexion impossible (délai dépassé)');
        transport = created.transport;
        const device = new DreameVacuumDevice(logger, cfg.name || 'Aspirateur', transport, 60000);
        if (created.model) {
          device.info.model = created.model;
        }
        await withTimeout(device.readInfo(), 8000, 'miIO.info');
        await withTimeout(device.fetchState(), 15000, "L'aspirateur ne répond pas (délai dépassé)");
        return {
          via: transport.name,
          model: device.info.model,
          firmware: device.info.firmware,
          battery: device.battery,
          status: device.statusLabel,
          error: device.error || 0,
          consumables: {
            mainBrush: device.state.MAIN_BRUSH_LEFT,
            sideBrush: device.state.SIDE_BRUSH_LEFT,
            filter: device.state.FILTER_LEFT,
            mopPad: device.state.MOP_PAD_LEFT,
          },
        };
      } catch (err) {
        throw new RequestError(err.message || String(err), { step: 'test' });
      } finally {
        if (transport) {
          transport.close();
        }
      }
    }
  }

  return new UiServer();
})();
