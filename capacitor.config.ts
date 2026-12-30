import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.grisard.led',
  appName: 'Ореол',
  webDir: 'dist',
  android: {
    backgroundColor: '#0c0d11',
    allowMixedContent: false,
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: 'DARK',
      backgroundColor: '#0c0d11',
    },
    BluetoothLe: {
      displayStrings: {
        scanning: 'Поиск RGB-лент рядом…',
        cancel: 'Отмена',
        availableDevices: 'Найденные ленты',
        noDeviceFound: 'Устройства не найдены',
      },
    },
    CapacitorUpdater: {
      autoUpdate: 'off',
      statsUrl: '',
      resetWhenUpdate: true,
      http3: false,
      responseTimeout: 30,
    },
  },
};

export default config;
