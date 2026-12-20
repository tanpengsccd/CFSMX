const OS_ICON_BASE = 'os-icons/'

const OS_CONFIGS = [
  { name: 'AlmaLinux', image: 'os-alma.svg', keywords: ['alma', 'almalinux'] },
  { name: 'Alpine Linux', image: 'os-alpine.webp', keywords: ['alpine'] },
  { name: 'CentOS', image: 'os-centos.svg', keywords: ['centos', 'cent os'] },
  { name: 'Debian', image: 'os-debian.svg', keywords: ['debian', 'deb'] },
  { name: 'Ubuntu', image: 'os-ubuntu.svg', keywords: ['ubuntu', 'elementary'] },
  { name: 'macOS', image: 'os-macos.svg', keywords: ['macos', 'mac os', 'darwin', 'os x'] },
  { name: 'Windows', image: 'os-windows.svg', keywords: ['windows', 'win32', 'win64', 'win10', 'win11', 'microsoft'] },
  { name: 'Arch Linux', image: 'os-arch.svg', keywords: ['arch'] },
  { name: 'Kali Linux', image: 'os-kail.svg', keywords: ['kail', 'kali'] },
  { name: 'iStoreOS', image: 'os-istore.png', keywords: ['istore'] },
  { name: 'OpenWrt', image: 'os-openwrt.svg', keywords: ['openwrt', 'open wrt', 'open-wrt', 'immortalwrt', 'qwrt', 'kwrt'] },
  { name: 'NixOS', image: 'os-nix.svg', keywords: ['nixos', 'nix'] },
  { name: 'Rocky Linux', image: 'os-rocky.svg', keywords: ['rocky'] },
  { name: 'Fedora', image: 'os-fedora.svg', keywords: ['fedora'] },
  { name: 'openSUSE', image: 'os-openSUSE.svg', keywords: ['opensuse', 'suse'] },
  { name: 'Gentoo', image: 'os-gentoo.svg', keywords: ['gentoo'] },
  { name: 'Red Hat', image: 'os-redhat.svg', keywords: ['redhat', 'rhel', 'red hat'] },
  { name: 'Linux Mint', image: 'os-mint.svg', keywords: ['mint'] },
  { name: 'Manjaro', image: 'os-manjaro-.svg', keywords: ['manjaro'] },
  { name: 'Armbian', image: 'os-armbian.png', keywords: ['armbian', 'armbox'] },
  { name: 'Synology DSM', image: 'os-synology.ico', keywords: ['synology', 'dsm'] },
  { name: 'Proxmox VE', image: 'os-proxmox.ico', keywords: ['proxmox', 'pve'] },
  { name: 'Alibaba Cloud', image: 'os-alibaba.svg', keywords: ['alibaba', 'aliyun', 'alinux', 'anolis', '阿里', '龙蜥'] },
  { name: 'OpenCloudOS', image: 'os-opencloud.svg', keywords: ['opencloud'] },
  { name: 'Oracle Linux', image: 'os-oracle.svg', keywords: ['oracle'] }
]

const DEFAULT_OS = { name: 'Unknown', image: 'os-unknown.svg' }

export function findOSConfig(osString) {
  const text = String(osString || '').toLowerCase().trim()
  if (!text) return DEFAULT_OS
  for (const cfg of OS_CONFIGS) {
    if (cfg.keywords.some(kw => text.includes(kw))) return cfg
  }
  return DEFAULT_OS
}

export function getOSIconPath(osString) {
  return `${OS_ICON_BASE}${findOSConfig(osString).image}`
}

export function getOSDisplayName(osString) {
  const cfg = findOSConfig(osString)
  if (cfg !== DEFAULT_OS) return cfg.name
  const raw = String(osString || '').trim()
  if (!raw) return DEFAULT_OS.name
  return raw.split(/[\s/]/)[0] || DEFAULT_OS.name
}
