from rest_framework import routers
from django.urls import path, include
from elections_app.public import public_election, public_register, public_login, public_verify_registration
from elections_app import station as st
from elections_app import bureau as bu
from elections_app.views import (
    InstitutionViewSet, ElectionViewSet, CandidateViewSet, 
    VoterViewSet, VoteViewSet,
    institution_register, institution_login, voter_login,
    verify_voter_email, verify_receipt,
)
# Verification-related views removed from URL config (verification disabled)

router = routers.DefaultRouter()
router.register(r'institutions', InstitutionViewSet, basename='institution')
router.register(r'elections', ElectionViewSet, basename='election')
# Ballot endpoints removed; voting is now election-level
router.register(r'candidates', CandidateViewSet, basename='candidate')
router.register(r'voters', VoterViewSet, basename='voter')
router.register(r'votes', VoteViewSet, basename='vote')

urlpatterns = [
    path('', include(router.urls)),
    path('auth/institution/register/', institution_register, name='institution_register'),
    path('auth/institution/login/', institution_login, name='institution_login'),
    path('auth/voter/login/', voter_login, name='voter_login'),
    path('auth/voter/verify_email/', verify_voter_email, name='verify_voter_email'),
    path('receipts/verify/', verify_receipt, name='verify_receipt'),
    path('e/<slug:slug>/', public_election, name='public_election'),
    path('e/<slug:slug>/register/', public_register, name='public_register'),
    path('e/<slug:slug>/login/', public_login, name='public_login'),
    path('e/<slug:slug>/verify-email/', public_verify_registration, name='public_verify_registration'),
    path('bureau/login/', bu.bureau_login, name='bureau_login'),
    path('bureau/me/', bu.bureau_me, name='bureau_me'),
    path('bureau/entry/', bu.bureau_entry, name='bureau_entry'),
    path('station/login/', st.station_login, name='station_login'),
    path('station/me/', st.station_me, name='station_me'),
    path('station/voters/', st.station_voters, name='station_voters'),
    path('station/checkin/', st.station_checkin, name='station_checkin'),
    path('station/cancel/', st.station_cancel, name='station_cancel'),
    path('station/cast/', st.station_cast, name='station_cast'),
    path('station/bundle/', st.station_bundle, name='station_bundle'),
    path('station/sync/', st.station_sync, name='station_sync'),
]
