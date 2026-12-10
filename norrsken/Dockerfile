ARG BUILD_FROM
FROM ${BUILD_FROM}
# Node.js runs the app, ffmpeg gives MKV playback, audio tracks and subtitles
# samba-client: smbclient, for a Time Capsule that only speaks SMB1 (see DOCS)
# util-linux-misc: fallocate, which gives memory back while a download passes through it (busybox's own can't)
RUN apk add --no-cache nodejs ffmpeg jq curl samba-client util-linux-misc
WORKDIR /app
COPY app/ /app/
COPY run.sh /run.sh
RUN chmod a+x /run.sh
CMD [ "/run.sh" ]
