#!/bin/bash -e

/usr/local/lib/whisplay-image/provision-basic.sh
# The stable driver installer may have written an older ALSA configuration.
install -m 0644 /usr/local/lib/whisplay-image/asound.conf /etc/asound.conf
install -m 0644 /usr/local/lib/whisplay-image/alsa-release /etc/whisplay-image/alsa-release
rm -rf /usr/local/lib/whisplay-image
