import React, { useState } from 'react';
import { Box } from '@mui/material';

// Awatar konta: wgrane zdjecie albo kolko z inicjalem (gdy brak zdjecia lub nie da sie go wczytac)
const UserAvatar = ({ user, name, src, size = 36, sx }) => {
  const [broken, setBroken] = useState(false);
  const label = name || (user && (user.displayName || user.username)) || '?';
  const url = src !== undefined ? src : user && user.avatar;
  const initial = String(label).trim().charAt(0).toUpperCase() || '?';
  const common = { width: size, height: size, borderRadius: '50%', flexShrink: 0, border: '2px solid var(--gold)', ...sx };
  if (url && !broken) {
    return <Box component="img" src={url} alt="" aria-hidden="true" onError={() => setBroken(true)} sx={{ ...common, objectFit: 'cover', display: 'block' }} />;
  }
  return (
    <Box
      aria-hidden="true"
      sx={{
        ...common,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: 800,
        fontSize: Math.round(size * 0.46),
        color: '#1a1205',
        background: 'linear-gradient(135deg, var(--gold-light), var(--gold-deep))',
      }}
    >
      {initial}
    </Box>
  );
};

export default UserAvatar;
