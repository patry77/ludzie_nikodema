import React, { useState, useEffect, useRef, useLayoutEffect } from 'react';
import {
  Container,
  Typography,
  Box,
  Button,
  Grid,
  Alert,
  Snackbar,
  Chip,
  CircularProgress,
  Link,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
} from '@mui/material';
import {
  ThumbUp as ThumbUpIcon,
  ThumbDown as ThumbDownIcon,
  AttachMoney as MoneyIcon,
  Person as PersonIcon,
  CheckCircle as CheckCircleIcon,
  Close as CloseIcon,
  Edit as EditIcon,
} from '@mui/icons-material';

const API_URL = process.env.REACT_APP_API_URL || '/api';


// Component to handle individual Airbnb embed (same approach as EmbedTestPage)
const AirbnbEmbed = ({ embedCode, id }) => {
  const embedRef = useRef(null);

  useEffect(() => {
    if (!embedRef.current) return;

    const initializeEmbed = () => {
      if (window.Airbnb && window.Airbnb.Embeds) {
        try {
          window.Airbnb.Embeds.init();
        } catch (error) {
          console.error('Error initializing Airbnb embed:', error);
        }
      }
    };

    // Remove any existing script first (same as EmbedTestPage)
    const existingScript = document.querySelector('script[src*="airbnb_jssdk"]');
    if (existingScript) {
      existingScript.remove();
    }

    // Load script manually (same as EmbedTestPage)
    const script = document.createElement('script');
    script.src = 'https://www.airbnb.com/embeddable/airbnb_jssdk';
    script.async = false; // Load synchronously
    
    script.onload = () => {
      // Wait a bit for Airbnb object to be available
      setTimeout(() => {
        initializeEmbed();
        
        // Keep checking periodically
        let attempts = 0;
        const checkInterval = setInterval(() => {
          attempts++;
          initializeEmbed();
          if (window.Airbnb && window.Airbnb.Embeds) {
            clearInterval(checkInterval);
          } else if (attempts > 20) {
            clearInterval(checkInterval);
          }
        }, 500);
      }, 1000);
    };
    
    document.head.appendChild(script);
    
    // Also check periodically in case script loads but object doesn't appear
    let attempts = 0;
    const periodicCheck = setInterval(() => {
      attempts++;
      initializeEmbed();
      if (window.Airbnb && window.Airbnb.Embeds) {
        clearInterval(periodicCheck);
      } else if (attempts > 30) {
        clearInterval(periodicCheck);
      }
    }, 1000);

    return () => clearInterval(periodicCheck);
  }, [embedCode]);

  return (
    <Box
      ref={embedRef}
      id={`airbnb-embed-${id}`}
      sx={{
        width: '100%',
        minHeight: 450,
        position: 'relative',
        overflow: 'visible',
        backgroundColor: 'transparent',
        display: 'block',
        padding: '8px',
        '& .airbnb-embed-frame': {
          width: '100% !important',
          maxWidth: '100% !important',
          height: '450px !important',
          minHeight: '450px !important',
          margin: '0 !important',
        }
      }}
      dangerouslySetInnerHTML={{
        __html: embedCode
      }}
    />
  );
};

// Prosta karta oferty z samego linku: zdjecie, nazwa i przycisk do Airbnb (bez zewnetrznych skryptow)
const ListingCard = ({ obj }) => {
  const href = typeof obj.url === 'string' && /^https:\/\//i.test(obj.url) ? obj.url : '';
  const image = typeof obj.imageUrl === 'string' && /^https:\/\//i.test(obj.imageUrl) ? obj.imageUrl : '';
  const open = (e) => {
    if (!href) e.preventDefault();
  };
  return (
    <Box>
      <Box
        component={href ? 'a' : 'div'}
        href={href || undefined}
        target="_blank"
        rel="noopener noreferrer"
        onClick={open}
        aria-label={obj.name ? `Otwórz w Airbnb: ${obj.name}` : 'Otwórz w Airbnb'}
        sx={{ display: 'block', position: 'relative', aspectRatio: '16 / 10', background: 'linear-gradient(135deg, rgba(var(--accent-rgb),0.35), rgba(0,0,0,0.35))', overflow: 'hidden' }}
      >
        {image ? (
          <img src={image} alt={obj.name || 'Zdjęcie oferty'} loading="lazy" referrerPolicy="no-referrer" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
        ) : (
          <Box sx={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '3rem' }} aria-hidden="true">🏡</Box>
        )}
      </Box>
      <Box sx={{ px: 3, pt: 2, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        <Typography sx={{ fontWeight: 800, fontSize: '1.15rem', lineHeight: 1.25, color: 'var(--ink)' }}>{obj.name || 'Oferta Airbnb'}</Typography>
        {obj.subtitle && <Typography variant="body2" sx={{ color: 'var(--ink-dim)' }}>{obj.subtitle}</Typography>}
        {href && (
          <Link href={href} target="_blank" rel="noopener noreferrer" underline="hover" sx={{ color: 'var(--gold)', fontWeight: 700, mt: 0.5, width: 'fit-content' }}>
            Zobacz na Airbnb ↗
          </Link>
        )}
      </Box>
    </Box>
  );
};

const WakacjePage = () => {
  const [objects, setObjects] = useState([]);
  const [votedObjects, setVotedObjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });
  const [voting, setVoting] = useState({});
  const [selectedCountry, setSelectedCountry] = useState('wszystkie');
  const [voters, setVoters] = useState([]);
  const [selectedVoterName, setSelectedVoterName] = useState('');
  const [showVoterDialog, setShowVoterDialog] = useState(false);

  // Load selected voter name from cookie
  useEffect(() => {
    const getCookie = (name) => {
      const value = `; ${document.cookie}`;
      const parts = value.split(`; ${name}=`);
      if (parts.length === 2) return parts.pop().split(';').shift();
      return null;
    };
    
    const savedName = getCookie('voterName');
    if (savedName) {
      setSelectedVoterName(savedName);
    } else {
      setShowVoterDialog(true);
    }
  }, []);

  useEffect(() => {
    fetchObjects();
    fetchVoters();
    if (selectedVoterName) {
      fetchMyVotes();
    }
  }, [selectedVoterName]);

  const fetchObjects = async () => {
    try {
      setLoading(true);
      const response = await fetch(`${API_URL}/airbnb`);
      if (!response.ok) throw new Error('Błąd podczas pobierania obiektów');
      const data = await response.json();
      setObjects(data.objects || []);
    } catch (error) {
      console.error('Error fetching objects:', error);
      showSnackbar('Błąd podczas pobierania obiektów', 'error');
    } finally {
      setLoading(false);
    }
  };



  const fetchVoters = async () => {
    try {
      const response = await fetch(`${API_URL}/voters`);
      if (response.ok) {
        const data = await response.json();
        setVoters(data || []);
      }
    } catch (error) {
      console.error('Error fetching voters:', error);
    }
  };

  const fetchMyVotes = async () => {
    if (!selectedVoterName) return;
    
    try {
      const response = await fetch(`${API_URL}/airbnb/votes/me?voterName=${encodeURIComponent(selectedVoterName)}`);
      if (response.ok) {
        const data = await response.json();
        setVotedObjects(data.votes || []);
      }
    } catch (error) {
      console.error('Error fetching votes:', error);
    }
  };

  const handleVoterSelect = (name) => {
    setSelectedVoterName(name);
    // Save to cookie (expires in 1 year)
    const expires = new Date();
    expires.setFullYear(expires.getFullYear() + 1);
    document.cookie = `voterName=${name}; expires=${expires.toUTCString()}; path=/`;
    setShowVoterDialog(false);
  };

  const handleVote = async (objectId) => {
    if (!selectedVoterName) {
      setShowVoterDialog(true);
      return;
    }

    // Check if already voted (client-side check)
    if (votedObjects.includes(objectId)) {
      showSnackbar('Już głosowałeś na ten obiekt', 'warning');
      return;
    }

    try {
      setVoting({ ...voting, [objectId]: true });
      const response = await fetch(`${API_URL}/airbnb/${objectId}/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voterName: selectedVoterName }),
      });

      if (response.ok) {
        // Add to voted objects
        const newVotedObjects = [...votedObjects, objectId];
        setVotedObjects(newVotedObjects);
        // Update object vote count
        setObjects(objects.map(obj => 
          obj.id === objectId 
            ? { ...obj, votesCount: (obj.votesCount || 0) + 1 }
            : obj
        ));
        showSnackbar('Głos został oddany!', 'success');
      } else {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Błąd podczas głosowania');
      }
    } catch (error) {
      console.error('Error voting:', error);
      showSnackbar(error.message || 'Błąd podczas głosowania', 'error');
    } finally {
      setVoting({ ...voting, [objectId]: false });
    }
  };

  const handleUnvote = async (objectId) => {
    if (!selectedVoterName) return;

    try {
      setVoting({ ...voting, [objectId]: true });
      const response = await fetch(`${API_URL}/airbnb/${objectId}/vote?voterName=${encodeURIComponent(selectedVoterName)}`, {
        method: 'DELETE',
      });

      if (response.ok) {
        // Remove from voted objects
        const newVotedObjects = votedObjects.filter(id => id !== objectId);
        setVotedObjects(newVotedObjects);
        // Update object vote count
        setObjects(objects.map(obj => 
          obj.id === objectId 
            ? { ...obj, votesCount: Math.max(0, (obj.votesCount || 0) - 1) }
            : obj
        ));
        showSnackbar('Głos został cofnięty!', 'success');
      } else {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Błąd podczas cofania głosu');
      }
    } catch (error) {
      console.error('Error unvoting:', error);
      showSnackbar(error.message || 'Błąd podczas cofania głosu', 'error');
    } finally {
      setVoting({ ...voting, [objectId]: false });
    }
  };

  const showSnackbar = (message, severity = 'success') => {
    setSnackbar({ open: true, message, severity });
  };

  const handleCloseSnackbar = () => {
    setSnackbar({ ...snackbar, open: false });
  };

  if (loading) {
  // Get unique countries
  // Filter objects by country

  return (
      <Container maxWidth="lg" className="py-8 relative z-20">
        <Box className="flex justify-center items-center min-h-screen">
          <CircularProgress size={60} sx={{ color: 'var(--gold)' }} />
        </Box>
      </Container>
    );
  }

  // Get unique countries
  const countries = [...new Set(objects.map(obj => obj.country || 'Inny').filter(c => c))];
  // Filter objects by country
  const filteredObjects = selectedCountry === 'wszystkie' ? objects : objects.filter(obj => (obj.country || 'Inny') === selectedCountry);

  const goldBtn = {
    color: '#1a1205',
    fontWeight: 700,
    background: 'linear-gradient(120deg, var(--gold-light), var(--gold) 55%, var(--gold-deep))',
    '&:hover': { filter: 'brightness(1.06)' },
    '&.Mui-disabled': { opacity: 0.5, color: '#1a1205' },
  };
  const pill = (active) => ({
    cursor: 'pointer',
    font: 'inherit',
    fontWeight: 600,
    fontSize: '0.95rem',
    px: 2.5,
    py: 1,
    borderRadius: 999,
    border: active ? '1px solid transparent' : '1px solid rgba(var(--accent-rgb),0.4)',
    color: active ? '#1a1205' : 'var(--ink)',
    background: active ? 'linear-gradient(120deg, var(--gold-light), var(--gold) 55%, var(--gold-deep))' : 'rgba(255,255,255,0.05)',
    transition: 'transform .15s ease, background .15s ease',
    '&:hover': { transform: 'translateY(-2px)', background: active ? undefined : 'rgba(255,255,255,0.12)' },
  });
  const tag = (color) => ({ bgcolor: `${color}22`, color, border: `1px solid ${color}66`, fontWeight: 600 });

  return (
    <Container maxWidth="lg" sx={{ py: { xs: 4, md: 6 }, position: 'relative', zIndex: 20 }}>
      <Box className="glass rise-in" sx={{ textAlign: 'center', px: { xs: 3, md: 6 }, py: { xs: 5, md: 7 }, mb: 5, position: 'relative', overflow: 'hidden' }}>
        <Box
          aria-hidden="true"
          sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: 'radial-gradient(600px 220px at 50% 0%, rgba(var(--accent-rgb),0.18), transparent 70%)' }}
        />
        <Typography sx={{ letterSpacing: 4, textTransform: 'uppercase', fontSize: '0.8rem', color: 'var(--gold)', mb: 1.5, position: 'relative' }}>
          Głosowanie na obiekty Airbnb
        </Typography>
        <Typography variant="h2" className="gold-text" sx={{ fontSize: { xs: '2.4rem', sm: '3.4rem', md: '4.2rem' }, lineHeight: 1.1, mb: 2, position: 'relative' }}>
          Wakacje 🏖️
        </Typography>
        <Typography sx={{ color: 'var(--ink-dim)', fontSize: { xs: '1rem', md: '1.2rem' }, maxWidth: 640, mx: 'auto', mb: 3, position: 'relative' }}>
          Wybierz obiekty, które Ci się podobają. Możesz głosować na kilka obiektów!
        </Typography>
        <Button
          variant="contained"
          size="large"
          startIcon={<PersonIcon />}
          endIcon={<EditIcon />}
          onClick={() => setShowVoterDialog(true)}
          sx={{ ...goldBtn, position: 'relative' }}
        >
          {selectedVoterName ? `Głosujesz jako: ${selectedVoterName}` : 'Wybierz swoje imię'}
        </Button>
      </Box>

      {objects.length > 0 && (
        <Box sx={{ display: 'flex', gap: 1, justifyContent: 'center', flexWrap: 'wrap', mb: 5 }}>
          {['wszystkie', ...countries].map((c) => (
            <Box key={c} component="button" type="button" aria-pressed={selectedCountry === c} onClick={() => setSelectedCountry(c)} sx={pill(selectedCountry === c)}>
              {c === 'wszystkie' ? 'Wszystkie' : c}
            </Box>
          ))}
        </Box>
      )}

      {objects.length === 0 ? (
        <Box className="glass" sx={{ p: 6, textAlign: 'center' }}>
          <Typography sx={{ fontSize: '3rem', mb: 1 }} aria-hidden="true">🏖️</Typography>
          <Typography sx={{ color: 'var(--ink-dim)' }}>Brak obiektów do wyświetlenia. Obiekty można dodać w panelu administratora.</Typography>
        </Box>
      ) : (
        <Grid container spacing={3}>
          {filteredObjects.map((obj, i) => {
            const isVoted = votedObjects.includes(obj.id);
            const isVoting = voting[obj.id];

            return (
              <Grid item xs={12} md={6} lg={4} key={obj.id}>
                <Box
                  className="glass rise-in"
                  sx={{
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    animationDelay: `${Math.min(i, 12) * 60}ms`,
                    transition: 'transform .25s ease, border-color .25s ease',
                    '&:hover': { transform: 'translateY(-6px)', borderColor: 'rgba(var(--accent-rgb),0.65)' },
                  }}
                >
                  {obj.embedCode ? (
                    <Box sx={{ p: 1, backgroundColor: 'rgba(255,255,255,0.06)' }}>
                      <AirbnbEmbed embedCode={obj.embedCode} id={obj.id} />
                    </Box>
                  ) : (
                    <ListingCard obj={obj} />
                  )}

                  <Box sx={{ p: 3, flexGrow: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {obj.pros && obj.pros.length > 0 && (
                      <Box>
                        <Typography variant="subtitle2" sx={{ fontWeight: 700, color: '#7be0a4', mb: 0.75 }}>✅ Plusy</Typography>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                          {obj.pros.map((pro, idx) => (
                            <Chip key={idx} label={pro} size="small" sx={tag('#7be0a4')} />
                          ))}
                        </Box>
                      </Box>
                    )}

                    {obj.cons && obj.cons.length > 0 && (
                      <Box>
                        <Typography variant="subtitle2" sx={{ fontWeight: 700, color: '#ff9a9a', mb: 0.75 }}>❌ Minusy</Typography>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                          {obj.cons.map((con, idx) => (
                            <Chip key={idx} label={con} size="small" sx={tag('#ff9a9a')} />
                          ))}
                        </Box>
                      </Box>
                    )}

                    <Box>
                      {obj.price !== null && obj.price !== undefined && (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5, color: 'var(--ink)' }}>
                          <MoneyIcon sx={{ color: 'var(--gold)' }} />
                          <Typography variant="body2" sx={{ fontWeight: 600 }}>Cena: {obj.price.toFixed(2)} PLN</Typography>
                        </Box>
                      )}
                      {obj.pricePerPerson !== null && obj.pricePerPerson !== undefined && (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'var(--ink)' }}>
                          <PersonIcon sx={{ color: 'var(--gold)' }} />
                          <Typography variant="body2" sx={{ fontWeight: 600 }}>Cena za osobę: {obj.pricePerPerson.toFixed(2)} PLN</Typography>
                        </Box>
                      )}
                    </Box>

                    <Box sx={{ mt: 'auto', pt: 1 }}>
                      {isVoted ? (
                        <Button
                          variant="outlined"
                          fullWidth
                          startIcon={<ThumbDownIcon />}
                          onClick={() => handleUnvote(obj.id)}
                          disabled={isVoting}
                          sx={{ color: '#ff9a9a', borderColor: 'rgba(255,154,154,0.6)', '&:hover': { borderColor: '#ff9a9a', background: 'rgba(255,154,154,0.1)' } }}
                        >
                          {isVoting ? 'Cofanie...' : 'Cofnij głos'}
                        </Button>
                      ) : (
                        <Button
                          variant="contained"
                          fullWidth
                          startIcon={<ThumbUpIcon />}
                          onClick={() => handleVote(obj.id)}
                          disabled={isVoting || !selectedVoterName}
                          sx={goldBtn}
                        >
                          {isVoting ? 'Głosowanie...' : 'Głosuj'}
                        </Button>
                      )}
                      <Typography variant="body2" sx={{ textAlign: 'center', mt: 1.5, color: 'var(--ink-dim)' }}>
                        Głosów: <b style={{ color: 'var(--gold)' }}>{obj.votesCount || 0}</b>
                      </Typography>
                    </Box>
                  </Box>
                </Box>
              </Grid>
            );
          })}
        </Grid>
      )}

      {/* Voter Selection Dialog */}
      <Dialog open={showVoterDialog} onClose={() => setShowVoterDialog(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ pr: 6, bgcolor: '#fbf3e2' }}>
          <Typography variant="h6" component="span" className="font-bold" sx={{ color: 'var(--primary-dark)' }}>
            ☀️ Wybierz swoje imię
          </Typography>
          <IconButton
            aria-label="Zamknij"
            onClick={() => setShowVoterDialog(false)}
            sx={{ position: 'absolute', right: 8, top: 8 }}
          >
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" className="mb-3 text-gray-600">
            Wybierz swoje imię z listy, aby móc głosować na obiekty Airbnb.
          </Typography>
          {voters.length === 0 ? (
            <Typography variant="body2" className="text-gray-500">
              Brak dostępnych osób. Skontaktuj się z administratorem.
            </Typography>
          ) : (
            <List>
              {voters.map((name) => (
                <ListItem key={name} disablePadding>
                  <ListItemButton onClick={() => handleVoterSelect(name)}>
                    <ListItemText primary={name} />
                  </ListItemButton>
                </ListItem>
              ))}
            </List>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowVoterDialog(false)} sx={{ color: 'var(--primary-dark)' }}>
            Zamknij
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={snackbar.open}
        autoHideDuration={4000}
        onClose={handleCloseSnackbar}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={handleCloseSnackbar}
          severity={snackbar.severity}
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Container>
  );
};

export default WakacjePage;
