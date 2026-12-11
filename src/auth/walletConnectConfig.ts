export const WALLETCONNECT_PROJECT_ID =
  '17207cd806e482047afa557ad529d485';

export const WALLETCONNECT_OPTIONS = {
  projectId: WALLETCONNECT_PROJECT_ID,
  showQrModal: false,
  chains: [1] as [number],
  optionalChains: [10] as [number],
  methods: ['personal_sign'],
  optionalMethods: ['personal_sign'],
  events: ['accountsChanged', 'chainChanged'],
  optionalEvents: [],
  metadata: {
    name: 'Waystone',
    description: 'A playable interface for the social web.',
    url: 'https://0xterricola.github.io/waystone/',
    icons: []
  }
};
