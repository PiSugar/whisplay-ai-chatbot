#!/bin/bash
# In a clean Linux container with the SDK kernel, Wi-Fi and HAT+ sources.
set -euo pipefail
export ARCH=arm CROSS_COMPILE=arm-linux-gnueabihf-
cd /kernel
make rk3506_luckfox_defconfig
scripts/kconfig/merge_config.sh -m .config arch/arm/configs/rk3506-{display,wifibt,usb-otg}.config
features=(CHECKPOINT_RESTORE NAMESPACES PID_NS IPC_NS UTS_NS NET_NS USER_NS
  SYSVIPC POSIX_MQUEUE UNIX_DIAG PACKET_DIAG NETLINK_DIAG INET_DIAG INET_TCP_DIAG
  INET_UDP_DIAG INET_DIAG_DESTROY PACKET UNIX NETFILTER NETFILTER_XT_MARK
  PROC_PAGE_MONITOR FHANDLE FILE_LOCKING FANOTIFY INOTIFY_USER KALLSYMS CONFIGFS_FS
  IKCONFIG IKCONFIG_PROC SECCOMP SECCOMP_FILTER BPF_SYSCALL EVENTFD SIGNALFD TIMERFD
  MEDIA_SUPPORT MEDIA_CAMERA_SUPPORT VIDEO_DEV MEDIA_USB_SUPPORT USB_VIDEO_CLASS
  EPOLL POSIX_TIMERS TMPFS_XATTR TMPFS_POSIX_ACL VDSO KEYS TUN CGROUPS CGROUP_FREEZER)
for feature in "${features[@]}"; do scripts/config -e "$feature"; done
scripts/config --set-str LOCALVERSION '-lyracr1' -d WERROR -e DEBUG_INFO_NONE -d DEBUG_INFO_DWARF_TOOLCHAIN_DEFAULT
make olddefconfig
for feature in CHECKPOINT_RESTORE PID_NS IPC_NS UNIX_DIAG INET_DIAG NETLINK_DIAG PACKET_DIAG PROC_PAGE_MONITOR IKCONFIG_PROC USB_VIDEO_CLASS; do
    grep -x "CONFIG_$feature=y" .config
done
make -j8 zImage modules
make -j6 M=/sound modules
make -j6 M=/drivers/aic8800/aic8800 modules
make -j6 M=/drivers/aic8800/aic_btusb modules
rel=$(cat include/config/kernel.release)
dest=/out/lib/modules/$rel
make modules_install INSTALL_MOD_PATH=/out INSTALL_MOD_STRIP=1
mkdir -p "$dest/extra" "$dest/wifi"
arm-linux-gnueabihf-strip --strip-debug -o "$dest/extra/snd-soc-whisplay-plus.ko" /sound/snd-soc-whisplay-plus.ko
for mod in /drivers/aic8800/{aic8800/*,aic_btusb}/*.ko; do
    arm-linux-gnueabihf-strip --strip-debug -o "$dest/wifi/${mod##*/}" "$mod"
done
depmod -b /out "$rel"
cp arch/arm/boot/zImage .config /out
grep -x 'CONFIG_PAGE_OFFSET=0xB0000000' .config
